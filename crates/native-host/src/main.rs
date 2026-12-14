mod listener;
use bridge_protocol::*;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::PathBuf,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixListener,
    time::{Instant, timeout},
};

struct Endpoint {
    path: PathBuf,
    _lock: File,
}
impl Drop for Endpoint {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
        let _ = fs::remove_file(self.path.with_extension("lock"));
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
    let ep = Endpoint { path, _lock: lock };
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
async fn line(client: &mut Option<Peer>, buf: &mut Vec<u8>) -> io::Result<usize> {
    if let Some(c) = client {
        c.take((MAX + 1 - buf.len()) as u64)
            .read_until(b'\n', buf)
            .await
    } else {
        std::future::pending().await
    }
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
    let (endpoint, listener) = match bind(&label) {
        Ok(pair) => pair,
        Err(_) => return native(json!({"type":"error","reason":"RUNTIME"})).await,
    };
    if let Some(addr) = &address {
        use std::io::Write;
        writeln!(&endpoint._lock, "{addr}")?;
    }
    native(json!({"type":"ready","label":label,"version":1,"address":address})).await?;
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    tokio::spawn(async move {
        while let Ok(v) = read_native(&mut input).await {
            if tx.send(v).await.is_err() {
                break;
            }
        }
    });
    let mut client = None;
    let mut paired = false;
    let mut buf = vec![];
    let mut key = String::new();
    let mut pending = Value::Null;
    let mut deadline = Instant::now();
    let mut seq = 0;
    let mut total = 0;
    loop {
        let mut disconnect = false;
        tokio::select! {
         biased;
         msg=rx.recv()=>{
          let Some(m)=msg else{break};
          if m["type"]=="stop"{
            drop(incoming);drop(client);drop(config);drop(listener);drop(endpoint);
            return native(json!({"type":"stopped"})).await
          }
          if m["key"]!=key{continue}
          if let Some(c)=&mut client{
           match m["type"].as_str(){
            Some("disconnect")=>disconnect=true,
            Some("paired") if !paired=>{
             paired=true;
             disconnect=write_peer(c,&json!({"jsonrpc":"2.0","method":"paired"})).await.is_err()
            }
            Some("reply") if paired && !pending.is_null() && m["body"]["id"]==pending=>{
             disconnect=write_peer(c,&m["body"]).await.is_err();pending=Value::Null
            }
            Some("chunk") if paired && !pending.is_null() && m["id"]==pending && m["seq"]==seq=>{
             total+=m["data"].as_str().map_or(IMAGE_LIMIT+1,str::len);
             disconnect=total>IMAGE_LIMIT || write_peer(c,&json!({"jsonrpc":"2.0","method":"chunk","params":{"id":pending,"seq":seq,"data":m["data"]}})).await.is_err();
             if !disconnect{native(json!({"type":"ack","key":key,"id":pending,"seq":seq})).await?;seq+=1;}
            }
            _=>{}
           }
          }
         }
         _=tokio::time::sleep_until(deadline),if client.is_some()&&(!paired||!pending.is_null())=>{disconnect=true;}
         read=line(&mut client,&mut buf)=>{
          if !matches!(read,Ok(n) if n>0) || !paired || buf.len()>MAX || buf.last()!=Some(&b'\n'){disconnect=true}
          else{
           let q=serde_json::from_slice::<Value>(&buf).unwrap_or_default();buf.clear();
           if !valid(&q)||!pending.is_null(){
            let reason=if pending.is_null(){"INVALID_REQUEST"}else{"BUSY"};
            disconnect=write_peer(client.as_mut().unwrap(),&error(&q["id"],reason)).await.is_err()
           }else{
            seq=0;total=0;pending=q["id"].clone();
            deadline=Instant::now()+Duration::from_secs(90);
            native(json!({"type":"request","key":key,"body":q})).await?;
           }
          }
         }
         accepted=listener.accept(),if incoming.len()<12=>{
             let (stream,_)=accepted?;
             if stream.peer_cred()?.uid()==uid(){
                 incoming.spawn(listener::handshake(BufReader::new(Box::new(stream)),false,config.token.clone()));
             }
         }
         ready=incoming.join_next(),if !incoming.is_empty()=>{
          let Some(Ok(Ok((mut c,tcp))))=ready else{continue};
          if client.is_some(){let _=write_peer(&mut c,&error(&Value::Null,"BUSY")).await;continue}
          key=nonce()?;let phrase=&key[..8];
          if write_peer(&mut c,&json!({"jsonrpc":"2.0","method":"pair","params":{"phrase":phrase}})).await.is_err(){continue}
          deadline=Instant::now()+Duration::from_secs(60);
          native(json!({"type":"pair","key":key,"phrase":phrase,"transport":if tcp{"TCP"}else{"Unix"}})).await?;
          client=Some(c);
         }
         accepted=config.accept(),if incoming.len()<8=>{
             if let Ok(stream)=accepted{
                 incoming.spawn(listener::handshake(BufReader::new(Box::new(stream)),true,config.token.clone()));
             }
         }
        }
        if disconnect {
            client = None;
            paired = false;
            pending = Value::Null;
            buf.clear();
            native(json!({"type":"gone","key":key})).await?;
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
