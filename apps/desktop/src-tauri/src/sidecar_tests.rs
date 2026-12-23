use super::*;
use serde_json::json;
use std::io::Cursor;

#[test]
fn env_helpers_resolve_node_and_runtime_db() {
    let data_root = PathBuf::from("/tmp/app-data");
    assert_eq!(node_program(None), OsString::from("node"));
    assert_eq!(node_program(Some("".into())), OsString::from("node"));
    assert_eq!(
        node_program(Some("/opt/node/bin/node".into())),
        OsString::from("/opt/node/bin/node")
    );

    assert_eq!(
        resolve_runtime_db(None, &data_root).unwrap(),
        data_root.join("runtime/agent-runtime.sqlite")
    );
    assert_eq!(
        resolve_runtime_db(Some("   ".into()), &data_root).unwrap(),
        data_root.join("runtime/agent-runtime.sqlite")
    );
    assert_eq!(
        resolve_runtime_db(Some(":memory:".into()), &data_root).unwrap(),
        PathBuf::from(":memory:")
    );
    let cwd = std::env::current_dir().unwrap();
    assert_eq!(
        resolve_runtime_db(Some("tmp/./sidecar.sqlite".into()), &data_root).unwrap(),
        cwd.join("tmp/sidecar.sqlite")
    );
    let abs = std::env::temp_dir().join("explicit-runtime.sqlite");
    assert_eq!(
        resolve_runtime_db(Some(abs.clone().into()), &data_root).unwrap(),
        abs
    );
}

#[test]
fn read_frame_enforces_max_bytes_and_handles_boundaries() {
    let exact = vec![b'a'; MAX_FRAME_BYTES];
    let mut input = exact.clone();
    input.push(b'\n');
    input.extend_from_slice(b"next");

    let mut reader = BufReader::with_capacity(17, Cursor::new(input));
    assert_eq!(
        read_frame(&mut reader, MAX_FRAME_BYTES).unwrap(),
        Some(exact)
    );
    assert_eq!(
        read_frame(&mut reader, MAX_FRAME_BYTES).unwrap(),
        Some(b"next".to_vec())
    );
    assert_eq!(read_frame(&mut reader, MAX_FRAME_BYTES).unwrap(), None);

    let mut oversized = vec![b'x'; MAX_FRAME_BYTES + 1];
    oversized.extend_from_slice(b"tail\nok\n");
    let mut reader = BufReader::with_capacity(13, Cursor::new(oversized));
    assert_eq!(
        read_frame(&mut reader, MAX_FRAME_BYTES),
        Err(SidecarError::FrameTooLarge)
    );
    assert_eq!(
        read_frame(&mut reader, MAX_FRAME_BYTES).unwrap(),
        Some(b"ok".to_vec())
    );
}

#[test]
fn parse_inbound_validates_protocol_v1() {
    let ready =
        parse_inbound_message(br#"{"protocolVersion":1,"type":"ready","methods":["run.start"]}"#)
            .unwrap();
    assert_eq!(
        ready,
        InboundMessage::Ready {
            methods: vec!["run.start".into()]
        }
    );

    let event = parse_inbound_message(
        br#"{"protocolVersion":1,"type":"event","requestId":"r1","event":"step.status","stepId":"plan","status":"Running"}"#,
    )
    .unwrap();
    assert_eq!(
        event,
        InboundMessage::Event(StepStatusEvent {
            request_id: "r1".into(),
            step_id: "plan".into(),
            status: "Running".into(),
        })
    );

    let ok_resp = parse_inbound_message(
        br#"{"protocolVersion":1,"type":"response","requestId":"r1","ok":true,"data":{"runs":[]}}"#,
    )
    .unwrap();
    assert_eq!(
        ok_resp,
        InboundMessage::ResponseOk {
            request_id: "r1".into(),
            data: json!({"runs": []}),
        }
    );

    let null_err = parse_inbound_message(
        br#"{"protocolVersion":1,"type":"response","requestId":null,"ok":false,"error":{"code":"INVALID_JSON","message":"bad"}}"#,
    )
    .unwrap();
    assert_eq!(
        null_err,
        InboundMessage::ResponseErr {
            request_id: None,
            code: "INVALID_JSON".into(),
            message: "bad".into(),
        }
    );

    assert_eq!(
        parse_inbound_message(&[0xff, 0xfe]),
        Err(SidecarError::InvalidUtf8)
    );
    assert_eq!(
        parse_inbound_message(b"{bad"),
        Err(SidecarError::InvalidJson)
    );
    assert!(matches!(
        parse_inbound_message(br#"{"protocolVersion":2,"type":"ready","methods":[]}"#),
        Err(SidecarError::InvalidProtocol(_))
    ));
    assert!(matches!(
        parse_inbound_message(
            br#"{"protocolVersion":1,"type":"response","requestId":null,"ok":true,"data":{}}"#
        ),
        Err(SidecarError::InvalidProtocol(_))
    ));
    assert!(matches!(
        parse_inbound_message(
            br#"{"protocolVersion":1,"type":"event","requestId":"r1","event":"other","stepId":"s","status":"ok"}"#
        ),
        Err(SidecarError::InvalidProtocol(_))
    ));
}
