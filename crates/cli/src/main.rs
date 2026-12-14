use bridge_client::{Client, instances};
use serde_json::{Value, json};
use std::io::{self, BufRead};
fn main() -> io::Result<()> {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        Some("doctor") => {
            let bin = std::env::current_exe()?.with_file_name("bridge-native-host");
            let labels = instances()?;
            println!(
                "{}",
                json!({"host":bin.is_file(),"instances":labels,"addresses":bridge_client::endpoints(&labels)?,"runtime":bridge_protocol::runtime()?})
            );
        }
        Some("session") => {
            let mut c = Client::open(args.next().as_deref())?;
            println!("{}", c.greeting);
            println!("{}", c.pair()?);
            for line in io::stdin().lock().lines() {
                let q = serde_json::from_str::<Value>(&line?).unwrap_or_default();
                println!("{}", c.call(&q)?);
            }
        }
        _ => {
            return Err(io::Error::other(
                "Use bridge doctor | bridge session [instance]",
            ));
        }
    }
    Ok(())
}
