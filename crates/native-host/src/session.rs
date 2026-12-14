// Each task owns its peer and request table. Only the router writes Native
// Messaging frames, so concurrent sessions cannot interleave bytes.
use super::{Peer, write_peer};
use bridge_protocol::{IMAGE_LIMIT, MAX, error, valid};
use serde_json::{Value, json};
use std::{collections::HashMap, io};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt},
    sync::mpsc::{Receiver, Sender},
};

// Bound outstanding work so a pipelining client cannot grow the table forever.
const MAX_PENDING: usize = 32;

struct Transfer {
    seq: u64,
    total: usize,
}

pub async fn serve(
    mut peer: Peer,
    key: &str,
    tcp: bool,
    mut inbox: Receiver<Value>,
    events: &Sender<Value>,
) -> io::Result<()> {
    let phrase = &key[..8];
    let emit = |mut event: Value| {
        event["key"] = json!(key);
        async move {
            events
                .send(event)
                .await
                .map_err(|_| io::Error::other("Host closed"))
        }
    };
    // Register the session with the extension before the client receives its
    // greeting, so queued requests and replies always have a live owner.
    emit(json!({"type":"pair","phrase":phrase,"transport":if tcp {"TCP"} else {"Unix"}})).await?;
    write_peer(
        &mut peer,
        &json!({"jsonrpc":"2.0","method":"paired","params":{"phrase":phrase}}),
    )
    .await?;
    let mut buf = Vec::new();
    let mut pending = HashMap::<String, Transfer>::new();
    loop {
        tokio::select! {
            biased;
            msg = inbox.recv() => {
                let Some(m) = msg else { break };
                match m["type"].as_str() {
                    Some("disconnect") => break,
                    Some("reply") => {
                        let Some(id) = m["body"]["id"].as_str() else { continue };
                        if pending.remove(id).is_some() {
                            write_peer(&mut peer, &m["body"]).await?;
                        }
                    }
                    Some("chunk") => {
                        let Some(id) = m["id"].as_str() else { continue };
                        let Some(t) = pending.get_mut(id) else { continue };
                        let seq = m["seq"].as_u64().unwrap_or(u64::MAX);
                        let data = m["data"].as_str().unwrap_or("");
                        if seq != t.seq { continue; }
                        t.total += data.len();
                        if t.total > IMAGE_LIMIT {
                            pending.remove(id);
                            write_peer(&mut peer, &error(&json!(id), "IMAGE_LIMIT")).await?;
                            continue;
                        }
                        let chunk = json!({"jsonrpc":"2.0","method":"chunk","params":{"id":id,"seq":seq,"data":data}});
                        write_peer(&mut peer, &chunk).await?;
                        emit(json!({"type":"ack","id":id,"seq":seq})).await?;
                        t.seq += 1;
                    }
                    _ => {}
                }
            }
            read = read_line(&mut peer, &mut buf) => {
                if read? == 0 || buf.len() > MAX || buf.last() != Some(&b'\n') { break; }
                let q = serde_json::from_slice::<Value>(&buf).unwrap_or_default();
                buf.clear();
                let Some(id) = q["id"].as_str().filter(|_| valid(&q)) else {
                    write_peer(&mut peer, &error(&q["id"], "INVALID_REQUEST")).await?;
                    continue;
                };
                if pending.contains_key(id) || pending.len() >= MAX_PENDING {
                    write_peer(&mut peer, &error(&json!(id), "BUSY")).await?;
                    continue;
                }
                pending.insert(id.to_string(), Transfer { seq: 0, total: 0 });
                emit(json!({"type":"request","body":q})).await?;
            }
        }
    }
    Ok(())
}

async fn read_line(peer: &mut Peer, buf: &mut Vec<u8>) -> io::Result<usize> {
    peer.take((MAX + 1 - buf.len()) as u64)
        .read_until(b'\n', buf)
        .await
}
