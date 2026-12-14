use serde_json::{Value, json};
use std::{
    fs,
    io::{self, Read},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::PathBuf,
    sync::LazyLock,
};

pub const MAX: usize = 256 * 1024;
pub const IMAGE_LIMIT: usize = 8 * 1024 * 1024;
pub static METHODS: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../protocol/methods.json")).unwrap());
pub fn uid() -> u32 {
    unsafe { libc::geteuid() }
}
pub fn runtime() -> io::Result<PathBuf> {
    let base = PathBuf::from(
        std::env::var_os("XDG_RUNTIME_DIR").ok_or(io::Error::other("Set XDG_RUNTIME_DIR"))?,
    );
    let dir = base.join("browser-bridge");
    for p in [&base, &dir] {
        if p == &dir {
            match fs::DirBuilder::new().mode(0o700).create(p) {
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                _ => {}
            }
        }
        let m = p.symlink_metadata()?;
        if !p.is_absolute() || !m.is_dir() || m.mode() & 0o777 != 0o700 || m.uid() != uid() {
            return Err(io::Error::other("Private 0700 runtime directory required"));
        }
    }
    Ok(dir)
}
pub fn nonce() -> io::Result<String> {
    let mut b = [0; 8];
    fs::File::open("/dev/urandom")?.read_exact(&mut b)?;
    Ok(format!("{:016x}", u64::from_ne_bytes(b)))
}
pub fn error(id: &Value, reason: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":reason,"data":{"reason":reason}}})
}
pub fn valid(q: &Value) -> bool {
    let (Some(id), Some(method), Some(p)) = (
        q["id"].as_str(),
        q["method"].as_str(),
        q["params"].as_object(),
    ) else {
        return false;
    };
    if q["jsonrpc"] != "2.0" || id.is_empty() || id.len() > 80 {
        return false;
    }
    let Some(schema) = METHODS[method].as_object() else {
        return false;
    };
    p.keys().all(|k| schema.contains_key(k))
        && schema.iter().all(|(k, t)| match t.as_str() {
            Some("string") => p
                .get(k)
                .and_then(Value::as_str)
                .is_some_and(|v| !v.is_empty() && v.len() <= 2048),
            Some("text") => p
                .get(k)
                .and_then(Value::as_str)
                .is_some_and(|v| !v.is_empty() && v.len() <= 65536),
            Some("base64") => p.get(k).and_then(Value::as_str).is_some_and(|v| {
                !v.is_empty()
                    && v.len() <= 131072
                    && v.len() % 4 == 0
                    && v.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
            }),
            Some("number") => p
                .get(k)
                .and_then(Value::as_i64)
                .is_some_and(|n| (-2000..=2000).contains(&n)),
            Some("optional-number") => p
                .get(k)
                .is_none_or(|v| v.as_u64().is_some_and(|n| n <= 10000)),
            _ => false,
        })
}

use hmac::{Hmac, Mac};
use sha2::Sha256;

pub fn proof(token: &str, nonce: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(token.as_bytes()).expect("HMAC key");
    mac.update(nonce.as_bytes());
    mac
}
pub fn response(token: &str, nonce: &str) -> String {
    hex::encode(proof(token, nonce).finalize().into_bytes())
}
pub fn confirmed(token: &str, nonce: &str, tag: &str) -> bool {
    hex::decode(tag).is_ok_and(|bytes| proof(token, nonce).verify_slice(&bytes).is_ok())
}
