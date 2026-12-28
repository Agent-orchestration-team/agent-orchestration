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

    let cfg = SidecarConfig::for_runtime(Ok(data_root.clone())).unwrap();
    assert_eq!(
        cfg.desktop_tasks_dir,
        Some(data_root.join("desktop-tasks"))
    );
    assert_eq!(cfg.max_requests_per_session, DEFAULT_MAX_REQUESTS_PER_SESSION);
}

#[test]
fn frame_limits_are_separated_for_request_and_response() {
    assert_eq!(MAX_REQUEST_BYTES, 1_000_000);
    assert_eq!(MAX_RESPONSE_BYTES, 8_000_000);

    // Outbound request: exact 1,000,000 bytes passes, 1,000,001 bytes fails.
    let overhead = serde_json::to_vec(&json!({ "p": "" })).unwrap().len();
    let ok_req = json!({ "p": "a".repeat(MAX_REQUEST_BYTES - overhead) });
    assert_eq!(encode_frame(&ok_req, MAX_REQUEST_BYTES).unwrap().len(), MAX_REQUEST_BYTES + 1);
    let too_big_req = json!({ "p": "a".repeat(MAX_REQUEST_BYTES - overhead + 1) });
    assert_eq!(
        encode_frame(&too_big_req, MAX_REQUEST_BYTES),
        Err(SidecarError::FrameTooLarge)
    );

    // Inbound response: 167,714-byte demo payload passes cleanly.
    let demo_payload = vec![b'd'; 167_714];
    let mut input = demo_payload.clone();
    input.push(b'\n');
    let mut reader = BufReader::with_capacity(64, Cursor::new(input));
    assert_eq!(
        read_frame(&mut reader, MAX_RESPONSE_BYTES).unwrap(),
        Some(demo_payload)
    );

    // Inbound response boundary: exact 8,000,000 bytes passes, 8,000,001 drains and errors.
    let exact = vec![b'a'; MAX_RESPONSE_BYTES];
    let mut input = exact.clone();
    input.push(b'\n');
    input.extend_from_slice(b"next");
    let mut reader = BufReader::with_capacity(4096, Cursor::new(input));
    assert_eq!(
        read_frame(&mut reader, MAX_RESPONSE_BYTES).unwrap(),
        Some(exact)
    );
    assert_eq!(
        read_frame(&mut reader, MAX_RESPONSE_BYTES).unwrap(),
        Some(b"next".to_vec())
    );
    assert_eq!(read_frame(&mut reader, MAX_RESPONSE_BYTES).unwrap(), None);

    let mut oversized = vec![b'x'; MAX_RESPONSE_BYTES + 1];
    oversized.extend_from_slice(b"tail\nok\n");
    let mut reader = BufReader::with_capacity(4096, Cursor::new(oversized));
    assert_eq!(
        read_frame(&mut reader, MAX_RESPONSE_BYTES),
        Err(SidecarError::FrameTooLarge)
    );
    assert_eq!(
        read_frame(&mut reader, MAX_RESPONSE_BYTES).unwrap(),
        Some(b"ok".to_vec())
    );
}

#[test]
fn parse_inbound_preserves_step_status_fields_and_unknown_extras() {
    let ready = parse_inbound_message(
        br#"{"protocolVersion":1,"type":"ready","methods":["task.run","task.resume","task.resumePlan"]}"#,
    )
    .unwrap();
    assert_eq!(
        ready,
        InboundMessage::Ready {
            methods: vec!["task.run".into(), "task.resume".into(), "task.resumePlan".into()]
        }
    );

    let event_json = br#"{"protocolVersion":1,"type":"event","requestId":"r1","event":"step.status","stepId":"plan","status":"Completed","runId":"run-123","sequence":4,"reason":"cache_hit","reused":true,"futureField":{"nested":1}}"#;
    let event = parse_inbound_message(event_json).unwrap();
    match event {
        InboundMessage::Event(ev) => {
            assert_eq!(ev.request_id, "r1");
            assert_eq!(ev.step_id, "plan");
            assert_eq!(ev.status, "Completed");
            assert_eq!(ev.run_id.as_deref(), Some("run-123"));
            assert_eq!(ev.sequence, Some(4));
            assert_eq!(ev.reason.as_deref(), Some("cache_hit"));
            assert_eq!(ev.reused, Some(true));
            assert_eq!(ev.extra.get("futureField"), Some(&json!({"nested": 1})));

            let serialized = serde_json::to_value(&ev).unwrap();
            assert_eq!(serialized["runId"], "run-123");
            assert_eq!(serialized["sequence"], 4);
            assert_eq!(serialized["reason"], "cache_hit");
            assert_eq!(serialized["reused"], true);
            assert_eq!(serialized["futureField"], json!({"nested": 1}));
        }
        other => panic!("expected Event, got {other:?}"),
    }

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
    assert!(matches!(
        parse_inbound_message(
            br#"{"protocolVersion":1,"type":"event","requestId":"r1","event":"step.status","stepId":"s","status":"ok","sequence":"bad"}"#
        ),
        Err(SidecarError::InvalidProtocol(_))
    ));
}

#[test]
fn task_run_validation_helpers_check_uuid_prefix_and_inputs() {
    assert!(is_valid_uuid("550e8400-e29b-41d4-a716-446655440000"));
    assert!(is_valid_uuid("550E8400-E29B-41D4-A716-446655440000"));
    assert!(!is_valid_uuid("not-a-uuid"));
    assert!(!is_valid_uuid("550e8400e29b41d4a716446655440000"));

    assert!(is_reserved_auto_request_id("sc-auto-1"));
    assert!(!is_reserved_auto_request_id("req-1"));

    assert!(validate_task_inputs(&json!({})).is_ok());
    assert!(validate_task_inputs(&json!({ "source": "a".repeat(20_000) })).is_ok());
    assert!(validate_task_inputs(&json!("not-an-object")).is_err());
    assert!(validate_task_inputs(&json!({ "source": 123 })).is_err());
    assert!(validate_task_inputs(&json!({ "k".repeat(101): "ok" })).is_err());
    assert!(validate_task_inputs(&json!({ "source": "a".repeat(20_001) })).is_err());
}
