mod listener;
mod session;
use bridge_protocol::*;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs::{self, File},
    io,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::PathBuf,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixListener,
    time::timeout,
};

struct Endpoint {
    path: PathBuf,
    lock: File,
    token: Option<PathBuf>,
}
impl Drop for Endpoint {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
        let _ = fs::remove_file(self.path.with_extension("lock"));
        if let Some(token) = &self.token {
            let _ = fs::remove_file(token);
        }
    }
}
fn bind(label: &str) -> io::Result<(Endpoint, UnixListener)> {
    let dir = runtime()?;
    let guard = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(dir.join(".cleanup"))?;
    guard.lock()?;
    for entry in fs::read_dir(&dir)? {
        let p = entry?.path();
        if p.extension().is_some_and(|e| e == "lock")
            && p.file_stem().is_some_and(|s| {
                s.len() == 16 && s.as_encoded_bytes().iter().all(u8::is_ascii_hexdigit)
            })
            && let Ok(f) = File::open(&p)
            && f.try_lock().is_ok()
        {
            let _ = fs::remove_file(p.with_extension("sock"));
            let _ = fs::remove_file(p);
        }
    }
    let path = dir.join(format!("{label}.sock"));
    let lock = File::create_new(path.with_extension("lock"))?;
    lock.lock()?;
    let listener = UnixListener::bind(&path)?;
    let ep = Endpoint {
        path,
        lock,
        token: None,
    };
    fs::set_permissions(&ep.path, fs::Permissions::from_mode(0o600))?;
    Ok((ep, listener))
}
async fn read_native(input: &mut (impl tokio::io::AsyncRead + Unpin)) -> io::Result<Value> {
    let mut length = [0; 4];
    input.read_exact(&mut length).await?;
    let n = u32::from_ne_bytes(length) as usize;
    if !(1..=MAX).contains(&n) {
        return Err(io::Error::other("length"));
    }
    let mut buf = vec![0; n];
    input.read_exact(&mut buf).await?;
    Ok(serde_json::from_slice(&buf)?)
}
async fn native(v: Value) -> io::Result<()> {
    let bytes = serde_json::to_vec(&v)?;
    if bytes.len() > MAX {
        return Err(io::Error::other("length"));
    }
    let mut out = tokio::io::stdout();
    timeout(Duration::from_secs(2), async {
        out.write_all(&(bytes.len() as u32).to_ne_bytes()).await?;
        out.write_all(&bytes).await?;
        out.flush().await
    })
    .await?
}
trait Transport: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Transport for T {}
type Peer = BufReader<Box<dyn Transport>>;
async fn write_peer(peer: &mut Peer, v: &Value) -> io::Result<()> {
    let mut b = serde_json::to_vec(v)?;
    if b.len() > MAX {
        return Err(io::Error::other("length"));
    }
    b.push(b'\n');
    timeout(Duration::from_millis(500), peer.write_all(&b)).await?
}
async fn run() -> io::Result<()> {
    let mut input = tokio::io::stdin();
    let hello = timeout(Duration::from_secs(5), read_native(&mut input)).await??;
    if hello["type"] != "hello" || hello["version"] != 1 {
        return native(json!({"type":"error","reason":"VERSION"})).await;
    }
    let config = match listener::Config::open(&hello).await {
        Ok(config) => config,
        Err(reason) => return native(json!({"type":"error","reason":reason})).await,
    };
    let address = config
        .listener
        .as_ref()
        .map(|l| l.local_addr())
        .transpose()?
        .map(|a| a.to_string());
    let mut incoming = tokio::task::JoinSet::new();
    let label = nonce()?;
    let (mut endpoint, listener) = match bind(&label) {
        Ok(pair) => pair,
        Err(_) => return native(json!({"type":"error","reason":"RUNTIME"})).await,
    };
    if let Some(addr) = &address {
        use std::io::Write;
        writeln!(&endpoint.lock, "{addr}")?;
    }
    if let Some(token) = &config.token {
        use std::io::Write;
        let path = endpoint.path.with_extension("token");
        let mut file = File::options()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)?;
        file.write_all(token.as_bytes())?;
        endpoint.token = Some(path);
    }
    native(json!({"type":"ready","label":label,"version":1,"address":address,"maxSessions":config.max_sessions})).await?;
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    tokio::spawn(async move {
        while let Ok(v) = read_native(&mut input).await {
            if tx.send(v).await.is_err() {
                break;
            }
        }
    });
    let mut sessions = HashMap::<String, tokio::sync::mpsc::Sender<Value>>::new();
    let mut tasks = tokio::task::JoinSet::new();
    let (events, mut from_clients) = tokio::sync::mpsc::channel::<Value>(64);
    loop {
        tokio::select! {
            msg = rx.recv() => {
                let Some(m) = msg else { break };
                if m["type"] == "stop" {
                    drop(incoming);
                    drop(sessions);
                    tasks.shutdown().await;
                    drop(config);
                    drop(listener);
                    drop(endpoint);
                    return native(json!({"type":"stopped"})).await;
                }
                if let Some(key) = m["key"].as_str()
                    && let Some(tx) = sessions.get(key)
                    && tx.try_send(m.clone()).is_err()
                {
                    // A stuck peer must never block unrelated clients or Stop.
                    sessions.remove(key);
                }
            }
            Some(event) = from_clients.recv() => {
                let key = event["key"].as_str().unwrap();
                if event["type"] == "gone" {
                    sessions.remove(key);
                } else if !sessions.contains_key(key) {
                    continue;
                }
                native(event).await?;
            }
            Some(res) = tasks.join_next() => { res?; }
            accepted = listener.accept(), if incoming.len() < 12 => {
                let (stream, _) = accepted?;
                if stream.peer_cred()?.uid() == uid() {
                    incoming.spawn(listener::handshake(BufReader::new(Box::new(stream)), false, config.token.clone()));
                }
            }
            ready = incoming.join_next(), if !incoming.is_empty() => {
                let Some(Ok(Ok((mut peer, tcp)))) = ready else { continue };
                if sessions.len() >= config.max_sessions {
                    let _ = write_peer(&mut peer, &error(&Value::Null, "BUSY")).await;
                    continue;
                }
                let mut key = nonce()?;
                while sessions.keys().any(|k| k[..8] == key[..8]) { key = nonce()?; }
                let (tx, inbox) = tokio::sync::mpsc::channel(64);
                sessions.insert(key.clone(), tx);
                let sender = events.clone();
                tasks.spawn(async move {
                    let _ = session::serve(peer, &key, tcp, inbox, &sender).await;
                    let _ = sender.send(json!({"type":"gone","key":key})).await;
                });
            }
            accepted = config.accept(), if incoming.len() < 8 => {
                if let Ok(stream) = accepted {
                    incoming.spawn(listener::handshake(BufReader::new(Box::new(stream)), true, config.token.clone()));
                }
            }
        }
    }
    Ok(())
}
fn main() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let result = rt.block_on(run());
    rt.shutdown_background();
    if result.is_err() {
        std::process::exit(1)
    }
}
