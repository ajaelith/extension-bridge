use bridge_client::{Client, instances};
use bridge_protocol::METHODS;
use serde_json::{Value, json};
use std::io::{self, BufRead};
fn list() -> Value {
    let mut tools = vec![
        json!({"name":"bridge_connect","description":"Connect to a Browser Bridge instance label or token@host:port/session connection string.","inputSchema":{"type":"object","properties":{"instance":{"type":"string"}},"additionalProperties":false}}),
    ];
    for (method, params) in METHODS.as_object().unwrap() {
        let mut props = json!({});
        let mut required = vec![];
        for (k, t) in params.as_object().unwrap() {
            match t.as_str() {
                Some("string" | "text" | "base64") => {
                    required.push(k);
                    props[k] = json!({"type":"string"});
                }
                Some("optional-number") => props[k] = json!({"type":"integer"}),
                _ => {
                    required.push(k);
                    props[k] = json!({"type":"integer"});
                }
            }
        }
        tools.push(json!({"name":method.replace('.',"_"),"description":format!("Run {method} on the shared browser tab."),"inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":false}}));
    }
    json!({"tools":tools})
}
fn invoke(q: &Value, c: &mut Option<Client>) -> io::Result<Value> {
    let p = &q["params"];
    let name = p["name"].as_str().unwrap_or("");
    if name == "bridge_connect" {
        *c = None;
        let client = Client::open(p["arguments"]["instance"].as_str())?;
        let reply = client.greeting.clone();
        *c = Some(client);
        return Ok(reply);
    }
    let Some(client) = c else {
        return Err(io::Error::other(format!(
            "Use bridge_connect first. Instances {:?}",
            instances()?
        )));
    };
    let params = p.get("arguments").cloned().unwrap_or(json!({}));
    let reply=client.call(&json!({"id":q["id"].to_string(),"method":name.replace('_',"."),"jsonrpc":"2.0","params":params}))?;
    if let Some(data) = reply["result"]["image"].as_str() {
        return Ok(json!({"content":[{"type":"image","mimeType":"image/jpeg","data":data}]}));
    }
    Ok(reply)
}
fn main() -> io::Result<()> {
    let mut client = None;
    for line in io::stdin().lock().lines() {
        let Ok(q) = serde_json::from_str::<Value>(&line?) else {
            continue;
        };
        let Some(id) = q.get("id") else { continue };
        let result = match q["method"].as_str() {
            Some("initialize") => {
                json!({"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"browser-bridge","version":"0.1.1"}})
            }
            Some("ping") => json!({}),
            Some("tools/list") => list(),
            Some("tools/call") => {
                let result = invoke(&q, &mut client).unwrap_or_else(|e| {
                    client = None;
                    bridge_protocol::error(id, &e.to_string())
                });
                if result.get("content").is_some() {
                    result
                } else {
                    json!({"content":[{"type":"text","text":result.to_string()}],"isError":result.get("error").is_some()})
                }
            }
            _ => {
                println!(
                    "{}",
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unknown method"}})
                );
                continue;
            }
        };
        println!("{}", json!({"jsonrpc":"2.0","id":id,"result":result}));
    }
    Ok(())
}
