#[test]
fn shared_request_examples() {
    let cases: Vec<(bool, serde_json::Value)> =
        serde_json::from_str(include_str!("messages.json")).unwrap();
    for (expected, q) in cases {
        assert_eq!(bridge_protocol::valid(&q), expected)
    }
}
