use bridge_protocol::*;
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    time::Duration,
};
pub fn instances() -> io::Result<Vec<String>> {
    let mut labels = vec![];
    for e in fs::read_dir(runtime()?)? {
        let path = e?.path();
        if path.extension().is_some_and(|s| s == "sock")
            && let Some(s) = path.file_stem().and_then(|s| s.to_str())
            && s.len() == 16
            && s.bytes().all(|b| b.is_ascii_hexdigit())
            && let Ok(f) = fs::File::open(path.with_extension("lock"))
            && matches!(f.try_lock(), Err(fs::TryLockError::WouldBlock))
        {
            labels.push(s.to_string())
        }
    }
    labels.sort();
    Ok(labels)
}
trait Stream: Read + Write {}
impl<T: Read + Write> Stream for T {}
pub fn endpoints(labels: &[String]) -> io::Result<Value> {
    let base = runtime()?;
    let mut result = json!({});
    for label in labels {
        let addr = fs::read_to_string(base.join(format!("{label}.lock"))).unwrap_or_default();
        result[label] = json!(addr.trim().parse::<std::net::SocketAddr>().ok());
    }
    Ok(result)
}
pub struct Client {
    stream: BufReader<Box<dyn Stream>>,
    pub greeting: Value,
    paired: bool,
}
impl Client {
    pub fn open(label: Option<&str>) -> io::Result<Self> {
        if let Some(addr) = std::env::var_os("BRIDGE_ADDR") {
            if label.is_some() {
                return Err(io::Error::other(
                    "Choose an address or an instance, not both",
                ));
            }
            let addr: std::net::SocketAddr = addr
                .to_string_lossy()
                .parse()
                .map_err(|_| io::Error::other("Expected loopback IP and port"))?;
            if !addr.ip().is_loopback() {
                return Err(io::Error::other("Only loopback is supported"));
            }
            let sock = std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(2))?;
            sock.set_read_timeout(Some(Duration::from_secs(95)))?;
            sock.set_write_timeout(Some(Duration::from_secs(2)))?;
            sock.set_nodelay(true)?;
            return Self::connect(Box::new(sock), true);
        }
        let available = instances()?;
        let s = match label {
            Some(s) if available.iter().any(|a| a == s) => s,
            None if available.len() == 1 => &available[0],
            _ => {
                return Err(io::Error::other(format!(
                    "Choose a running instance from {available:?}"
                )));
            }
        };
        let sock = UnixStream::connect(runtime()?.join(format!("{s}.sock")))?;
        if rustix::net::sockopt::socket_peercred(&sock)?.uid.as_raw() != uid() {
            return Err(io::Error::other("Unexpected account"));
        }
        sock.set_read_timeout(Some(Duration::from_secs(95)))?;
        sock.set_write_timeout(Some(Duration::from_secs(2)))?;
        Self::connect(Box::new(sock), false)
    }
    fn connect(sock: Box<dyn Stream>, tcp: bool) -> io::Result<Self> {
        let mut c = Self {
            stream: BufReader::new(sock),
            greeting: Value::Null,
            paired: false,
        };
        c.greeting = c.read()?;
        if c.greeting["method"] == "bridge.hello" {
            let params = &c.greeting["params"];
            let challenge = params["challenge"]
                .as_str()
                .filter(|s| s.len() == 32)
                .ok_or(io::Error::other("Invalid greeting"))?;
            let proof = if params["tokenRequired"] == true {
                let token = std::env::var("BRIDGE_TOKEN")
                    .map_err(|_| io::Error::other("Set BRIDGE_TOKEN for this session"))?;
                Some(response(&token, challenge))
            } else {
                None
            };
            let reply = json!({"jsonrpc":"2.0","method":"bridge.connect","params":{"challenge":challenge,"proof":proof}});
            writeln!(c.stream.get_mut(), "{reply}")?;
            c.greeting = c.read()?;
        } else if tcp {
            return Err(io::Error::other("Unexpected listener"));
        }
        if c.greeting["error"]["message"] == "AUTH_REQUIRED" {
            return Err(io::Error::other("Token rejected"));
        }
        if c.greeting["method"] != "pair" {
            return Err(io::Error::other("Pairing unavailable or BUSY"));
        }
        Ok(c)
    }
    fn read(&mut self) -> io::Result<Value> {
        let mut buf = Vec::new();
        self.stream
            .by_ref()
            .take(MAX as u64 + 1)
            .read_until(b'\n', &mut buf)?;
        if buf.len() > MAX || buf.last() != Some(&b'\n') {
            return Err(io::Error::other("Disconnected"));
        }
        Ok(serde_json::from_slice(&buf)?)
    }
    pub fn pair(&mut self) -> io::Result<Value> {
        if self.paired {
            return Ok(json!({"method":"paired"}));
        }
        let reply = self.read()?;
        if reply["method"] != "paired" {
            return Err(io::Error::other("Approval required"));
        }
        self.paired = true;
        Ok(reply)
    }
    pub fn call(&mut self, q: &Value) -> io::Result<Value> {
        if !valid(q) {
            return Ok(error(&q["id"], "INVALID_REQUEST"));
        }
        self.pair()?;
        writeln!(self.stream.get_mut(), "{q}")?;
        let mut data = String::new();
        let mut seq = 0;
        loop {
            let mut r = self.read()?;
            if r["method"] == "chunk" {
                let p = &r["params"];
                let part = p["data"]
                    .as_str()
                    .ok_or(io::Error::other("Invalid chunk"))?;
                if p["id"] != q["id"] || p["seq"] != seq || data.len() + part.len() > IMAGE_LIMIT {
                    return Err(io::Error::other("Invalid transfer"));
                }
                data.push_str(part);
                seq += 1;
                continue;
            }
            if r["id"] != q["id"] {
                return Err(io::Error::other("Invalid response"));
            }
            if !data.is_empty() && r.get("result").is_some() {
                if r["result"]["chunks"] != seq {
                    return Err(io::Error::other("Incomplete transfer"));
                }
                r["result"]["image"] = json!(data);
            }
            return Ok(r);
        }
    }
}
