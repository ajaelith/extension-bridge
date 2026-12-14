// Both local transports feed the same session pool.
use super::{Peer, write_peer};
use bridge_protocol::{confirmed, error, nonce};
use serde_json::{Value, json};
use std::{io, net::IpAddr, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

pub struct Config {
    pub max_sessions: usize,
    pub listener: Option<TcpListener>,
    pub token: Option<Arc<str>>,
}
impl Config {
    pub async fn open(hello: &Value) -> Result<Self, &'static str> {
        let max_sessions = match hello.get("maxSessions") {
            None => 1,
            Some(v) => v
                .as_u64()
                .filter(|n| (1..=8).contains(n))
                .ok_or("SETTINGS")? as usize,
        };
        let address = match hello.get("address") {
            None => "127.0.0.1",
            Some(v) => v.as_str().ok_or("SETTINGS")?,
        };
        let port = match hello.get("port") {
            None => 0,
            Some(v) => v
                .as_u64()
                .and_then(|n| u16::try_from(n).ok())
                .ok_or("SETTINGS")?,
        };
        let token = match hello.get("token") {
            None | Some(Value::Null) => None,
            Some(v) => Some(Arc::from(
                v.as_str()
                    .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                    .ok_or("SETTINGS")?,
            )),
        };
        let listener = if address == "unix" {
            None
        } else {
            let ip = address.parse::<IpAddr>().map_err(|_| "SETTINGS")?;
            if !ip.is_loopback() {
                return Err("SETTINGS");
            }
            Some(TcpListener::bind((ip, port)).await.map_err(|_| "BIND")?)
        };
        Ok(Self {
            listener,
            token,
            max_sessions,
        })
    }
    pub async fn accept(&self) -> io::Result<TcpStream> {
        let Some(server) = &self.listener else {
            return std::future::pending().await;
        };
        let (stream, _) = server.accept().await?;
        stream.set_nodelay(true)?;
        Ok(stream)
    }
}

// Reject unrelated protocols before displaying a pairing prompt. A slow handshake
// never holds the activity slot and cannot prevent the native port from stopping.
pub async fn handshake(
    mut stream: Peer,
    tcp: bool,
    token: Option<Arc<str>>,
) -> io::Result<(Peer, bool)> {
    if !tcp && token.is_none() {
        return Ok((stream, tcp));
    }
    let challenge = nonce()? + &nonce()?;
    write_peer(&mut stream,&json!({"jsonrpc":"2.0","method":"bridge.hello","params":{"challenge":challenge,"tokenRequired":token.is_some()}})).await?;
    let mut input = vec![];
    timeout(
        Duration::from_secs(4),
        (&mut stream).take(1024).read_until(b'\n', &mut input),
    )
    .await??;
    let msg: Value = serde_json::from_slice(&input)?;
    let p = &msg["params"];
    let valid = input.last() == Some(&b'\n')
        && msg["jsonrpc"] == "2.0"
        && msg["method"] == "bridge.connect"
        && p["challenge"] == challenge
        && token.is_none_or(|t| {
            p["proof"]
                .as_str()
                .is_some_and(|tag| confirmed(&t, &challenge, tag))
        });
    if !valid {
        write_peer(&mut stream, &error(&Value::Null, "AUTH_REQUIRED")).await?;
        return Err(io::Error::other("Connection refused"));
    }
    Ok((stream, tcp))
}
