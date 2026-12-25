// 极简 protobuf 编解码器，仅覆盖桥接用到的 RustDesk 消息定义。

type FieldSpec = readonly [number, string, string]
type Schema = readonly FieldSpec[]

const SCHEMAS: Record<string, Schema> = {
  // ------------------------------------------------------------------ rendezvous
  KeyExchange: [
    [1, 'keys', '[]bytes'],
    [2, 'version', 'u32'],
    [3, 'signed_params', 'bytes'],
  ],
  PunchHoleRequest: [
    [1, 'id', 'str'],
    [2, 'nat_type', 'u32'],
    [3, 'licence_key', 'str'],
    [4, 'conn_type', 'u32'],
    [5, 'token', 'str'],
    [6, 'version', 'str'],
    [7, 'udp_port', 'u32'],
    [8, 'force_relay', 'bool'],
    [9, 'upnp_port', 'u32'],
    [10, 'socket_addr_v6', 'bytes'],
    [11, 'switch_code', 'str'],
    [12, 'webrtc_sdp_offer', 'str'],
  ],
  PunchHoleResponse: [
    [1, 'socket_addr', 'bytes'],
    [2, 'pk', 'bytes'],
    [3, 'failure', 'u32'],
    [4, 'relay_server', 'str'],
    [5, 'nat_type', 'u32'],
    [6, 'is_local', 'bool'],
    [7, 'other_failure', 'str'],
    [8, 'feedback', 'u32'],
    [9, 'is_udp', 'bool'],
    [10, 'upnp_port', 'u32'],
    [11, 'socket_addr_v6', 'bytes'],
    [12, 'webrtc_sdp_answer', 'str'],
  ],
  RequestRelay: [
    [1, 'id', 'str'],
    [2, 'uuid', 'str'],
    [3, 'socket_addr', 'bytes'],
    [4, 'relay_server', 'str'],
    [5, 'secure', 'bool'],
    [6, 'licence_key', 'str'],
    [7, 'conn_type', 'u32'],
    [8, 'token', 'str'],
    [11, 'switch_code', 'str'],
  ],
  RelayResponse: [
    [1, 'socket_addr', 'bytes'],
    [2, 'uuid', 'str'],
    [3, 'relay_server', 'str'],
    [4, 'id', 'str'],
    [5, 'pk', 'bytes'],
    [6, 'refuse_reason', 'str'],
    [7, 'version', 'str'],
    [9, 'feedback', 'u32'],
    [10, 'socket_addr_v6', 'bytes'],
    [11, 'upnp_port', 'u32'],
    [12, 'webrtc_sdp_answer', 'str'],
  ],
  RendezvousMessage: [
    [6, 'register_peer', '@RegisterPeer'],
    [8, 'punch_hole_request', '@PunchHoleRequest'],
    [9, 'punch_hole', '@PunchHole'],
    [10, 'punch_hole_sent', '@PunchHoleSent'],
    [11, 'punch_hole_response', '@PunchHoleResponse'],
    [14, 'configure_update', '@ConfigureUpdate'],
    [15, 'register_pk', '@RegisterPk'],
    [16, 'register_pk_response', '@RegisterPkResponse'],
    [17, 'software_update', '@SoftwareUpdate'],
    [18, 'request_relay', '@RequestRelay'],
    [19, 'relay_response', '@RelayResponse'],
    [20, 'test_nat_request', '@TestNatRequest'],
    [21, 'test_nat_response', '@TestNatResponse'],
    [25, 'key_exchange', '@KeyExchange'],
  ],
  RegisterPeer: [
    [1, 'id', 'str'],
    [2, 'serial', 'i32'],
  ],
  PunchHole: [
    [1, 'socket_addr', 'bytes'],
    [2, 'relay_server', 'str'],
    [3, 'nat_type', 'u32'],
    [4, 'udp_port', 'u32'],
    [5, 'force_relay', 'bool'],
    [6, 'upnp_port', 'u32'],
    [7, 'socket_addr_v6', 'bytes'],
    [10, 'webrtc_sdp_offer', 'str'],
  ],
  PunchHoleSent: [
    [1, 'socket_addr', 'bytes'],
    [2, 'id', 'str'],
    [3, 'relay_server', 'str'],
    [4, 'nat_type', 'u32'],
    [5, 'version', 'str'],
    [6, 'upnp_port', 'u32'],
    [7, 'socket_addr_v6', 'bytes'],
    [8, 'webrtc_sdp_answer', 'str'],
  ],
  RegisterPk: [
    [1, 'id', 'str'],
    [2, 'uuid', 'bytes'],
    [3, 'pk', 'bytes'],
    [4, 'old_id', 'str'],
    [5, 'no_register_device', 'bool'],
  ],
  RegisterPkResponse: [
    [1, 'result', 'u32'],
    [2, 'keep_alive', 'i32'],
  ],
  ConfigureUpdate: [
    [1, 'serial', 'i32'],
    [2, 'rendezvous_servers', '[]str'],
  ],
  SoftwareUpdate: [[1, 'url', 'str']],
  TestNatRequest: [[1, 'serial', 'i32']],
  TestNatResponse: [
    [1, 'port', 'i32'],
    [2, 'cu', '@ConfigureUpdate'],
  ],

  // ------------------------------------------------------------------ secure channel / login
  IdPk: [
    [1, 'id', 'str'],
    [2, 'pk', 'bytes'],
    [3, 'dtls_fingerprint', 'str'],
    [4, 'kx_version', 'u32'],
  ],
  SignedId: [[1, 'id', 'bytes']],
  PublicKey: [
    [1, 'asymmetric_value', 'bytes'],
    [2, 'symmetric_value', 'bytes'],
    [3, 'kx_version', 'u32'],
  ],
  Hash: [
    [1, 'salt', 'str'],
    [2, 'challenge', 'str'],
  ],
  LoginRequest: [
    [1, 'username', 'str'],
    [2, 'password', 'bytes'],
    [4, 'my_id', 'str'],
    [5, 'my_name', 'str'],
    [6, 'option', '@OptionMessage'],
    [7, 'file_transfer', '@FileTransfer'],
    [9, 'video_ack_required', 'bool'],
    [10, 'session_id', 'u64'],
    [11, 'version', 'str'],
    [12, 'os_login', '@OSLogin'],
    [13, 'my_platform', 'str'],
    [14, 'hwid', 'bytes'],
    [15, 'view_camera', '@ViewCamera'],
    [16, 'terminal', '@Terminal'],
    [17, 'avatar', 'str'],
  ],
  OSLogin: [
    [1, 'username', 'str'],
    [2, 'password', 'str'],
  ],
  ViewCamera: [],
  Terminal: [[1, 'service_id', 'str']],
  FileTransfer: [
    [1, 'dir', 'str'],
    [2, 'show_hidden', 'bool'],
  ],
  LoginResponse: [
    [1, 'error', 'str'],
    [2, 'peer_info', '@PeerInfo'],
    [3, 'enable_trusted_devices', 'bool'],
  ],
  OptionMessage: [
    [1, 'image_quality', 'u32'],
    [2, 'lock_after_session_end', 'u32'],
    [3, 'show_remote_cursor', 'u32'],
    [4, 'privacy_mode', 'u32'],
    [5, 'block_input', 'u32'],
    [6, 'custom_image_quality', 'i32'],
    [7, 'disable_audio', 'u32'],
    [8, 'disable_clipboard', 'u32'],
    [9, 'enable_file_transfer', 'u32'],
    [10, 'supported_decoding', '@SupportedDecoding'],
    [11, 'custom_fps', 'i32'],
    [12, 'disable_keyboard', 'u32'],
    [15, 'follow_remote_cursor', 'u32'],
    [16, 'follow_remote_window', 'u32'],
    [17, 'disable_camera', 'u32'],
    [18, 'terminal_persistent', 'u32'],
    [19, 'show_my_cursor', 'u32'],
  ],
  SupportedDecoding: [
    [1, 'ability_vp9', 'i32'],
    [2, 'ability_h264', 'i32'],
    [3, 'ability_h265', 'i32'],
    [4, 'prefer', 'u32'],
    [5, 'ability_vp8', 'i32'],
    [6, 'ability_av1', 'i32'],
    [7, 'i444', '@CodecAbility'],
    [8, 'prefer_chroma', 'u32'],
  ],
  CodecAbility: [
    [1, 'vp8', 'bool'],
    [2, 'vp9', 'bool'],
    [3, 'av1', 'bool'],
    [4, 'h264', 'bool'],
    [5, 'h265', 'bool'],
  ],
  SupportedEncoding: [
    [1, 'h264', 'bool'],
    [2, 'h265', 'bool'],
    [3, 'vp8', 'bool'],
    [4, 'av1', 'bool'],
  ],
  Features: [
    [1, 'privacy_mode', 'bool'],
    [2, 'terminal', 'bool'],
    [3, 'port_forward_mux', 'bool'],
  ],
  PeerInfo: [
    [1, 'username', 'str'],
    [2, 'hostname', 'str'],
    [3, 'platform', 'str'],
    [4, 'displays', '[]@DisplayInfo'],
    [5, 'current_display', 'i32'],
    [6, 'sas_enabled', 'bool'],
    [7, 'version', 'str'],
    [9, 'features', '@Features'],
    [10, 'encoding', '@SupportedEncoding'],
    [12, 'platform_additions', 'str'],
  ],
  DisplayInfo: [
    [1, 'x', 's32'],
    [2, 'y', 's32'],
    [3, 'width', 'i32'],
    [4, 'height', 'i32'],
    [5, 'name', 'str'],
    [6, 'online', 'bool'],
    [7, 'cursor_embedded', 'bool'],
    [9, 'scale', 'f64'],
  ],

  // ------------------------------------------------------------------ streaming / input
  TestDelay: [
    [1, 'time', 'u64'],
    [2, 'from_client', 'bool'],
    [3, 'last_delay', 'u32'],
    [4, 'target_bitrate', 'u32'],
  ],
  EncodedVideoFrames: [[1, 'frames', '[]@EncodedVideoFrame']],
  EncodedVideoFrame: [
    [1, 'data', 'bytes'],
    [2, 'key', 'bool'],
    [3, 'pts', 'u64'],
  ],
  VideoFrame: [
    [6, 'vp9s', '@EncodedVideoFrames'],
    [7, 'rgb', '@Rgb'],
    [8, 'yuv', '@Yuv'],
    [10, 'h264s', '@EncodedVideoFrames'],
    [11, 'h265s', '@EncodedVideoFrames'],
    [12, 'vp8s', '@EncodedVideoFrames'],
    [13, 'av1s', '@EncodedVideoFrames'],
    [14, 'display', 'i32'],
  ],
  Rgb: [[1, 'compress', 'bool']],
  Yuv: [
    [1, 'compress', 'bool'],
    [2, 'stride', 'i32'],
  ],
  CursorPosition: [
    [1, 'x', 's32'],
    [2, 'y', 's32'],
  ],
  CursorData: [
    [1, 'id', 'u64'],
    [2, 'hotx', 's32'],
    [3, 'hoty', 's32'],
    [4, 'width', 'i32'],
    [5, 'height', 'i32'],
    [6, 'colors', 'bytes'],
  ],
  AudioFrame: [[1, 'data', 'bytes']],
  Clipboard: [
    [1, 'compress', 'bool'],
    [2, 'content', 'bytes'],
    [3, 'width', 'i32'],
    [4, 'height', 'i32'],
    [5, 'format', 'u32'],
    [6, 'special_name', 'str'],
  ],
  MouseEvent: [
    [1, 'mask', 'i32'],
    [2, 'x', 's32'],
    [3, 'y', 's32'],
    [4, 'modifiers', '[]u32'],
  ],
  KeyEvent: [
    [1, 'down', 'bool'],
    [2, 'press', 'bool'],
    [3, 'control_key', 'u32'],
    [4, 'chr', 'u32'],
    [5, 'unicode', 'u32'],
    [6, 'seq', 'str'],
    [7, 'win2win_hotkey', 'u32'],
    [8, 'modifiers', '[]u32'],
    [9, 'mode', 'u32'],
  ],
  Misc: [
    [7, 'option', '@OptionMessage'],
    [9, 'close_reason', 'str'],
    [10, 'refresh_video', 'bool'],
    [12, 'video_received', 'bool'],
    [30, 'capture_displays', '@CaptureDisplays'],
    [31, 'refresh_video_display', 'i32'],
    [34, 'supported_encoding', '@SupportedEncoding'],
    [35, 'selected_sid', 'u64'],
    [38, 'follow_current_display', 'i32'],
  ],
  CaptureDisplays: [
    [1, 'add', '[]u32'],
    [2, 'sub', '[]u32'],
    [3, 'set', '[]u32'],
  ],
  MessageBox: [
    [1, 'msgtype', 'str'],
    [2, 'title', 'str'],
    [3, 'text', 'str'],
    [4, 'link', 'str'],
  ],

  // ------------------------------------------------------------------ terminal
  TerminalAction: [
    [1, 'open', '@OpenTerminal'],
    [2, 'data', '@TerminalData'],
    [3, 'resize', '@ResizeTerminal'],
    [4, 'close', '@CloseTerminal'],
  ],
  OpenTerminal: [
    [1, 'terminal_id', 'i32'],
    [2, 'rows', 'u32'],
    [3, 'cols', 'u32'],
  ],
  ResizeTerminal: [
    [1, 'terminal_id', 'i32'],
    [2, 'rows', 'u32'],
    [3, 'cols', 'u32'],
  ],
  TerminalData: [
    [1, 'terminal_id', 'i32'],
    [2, 'data', 'bytes'],
    [3, 'compressed', 'bool'],
  ],
  CloseTerminal: [[1, 'terminal_id', 'i32']],
  TerminalResponse: [
    [1, 'opened', '@TerminalOpened'],
    [2, 'data', '@TerminalData'],
    [3, 'closed', '@TerminalClosed'],
    [4, 'error', '@TerminalError'],
  ],
  TerminalOpened: [
    [1, 'terminal_id', 'i32'],
    [2, 'success', 'bool'],
    [3, 'message', 'str'],
    [4, 'pid', 'u32'],
    [5, 'service_id', 'str'],
    [6, 'persistent_sessions', '[]u32'],
    [7, 'replay_terminal_output', 'bool'],
  ],
  TerminalClosed: [
    [1, 'terminal_id', 'i32'],
    [2, 'exit_code', 'i32'],
  ],
  TerminalError: [
    [1, 'terminal_id', 'i32'],
    [2, 'message', 'str'],
  ],

  // ------------------------------------------------------------------ file transfer
  FileAction: [
    [1, 'read_dir', '@ReadDir'],
    [2, 'send', '@FileTransferSendRequest'],
    [3, 'receive', '@FileTransferReceiveRequest'],
    [4, 'create', '@FileDirCreate'],
    [5, 'remove_dir', '@FileRemoveDir'],
    [6, 'remove_file', '@FileRemoveFile'],
    [7, 'all_files', '@ReadAllFiles'],
    [8, 'cancel', '@FileTransferCancel'],
    [9, 'send_confirm', '@FileTransferSendConfirmRequest'],
    [10, 'rename', '@FileRename'],
    [11, 'read_empty_dirs', '@ReadEmptyDirs'],
  ],
  ReadDir: [
    [1, 'path', 'str'],
    [2, 'include_hidden', 'bool'],
  ],
  ReadEmptyDirs: [
    [1, 'path', 'str'],
    [2, 'include_hidden', 'bool'],
  ],
  ReadAllFiles: [
    [1, 'id', 'i32'],
    [2, 'path', 'str'],
    [3, 'include_hidden', 'bool'],
  ],
  FileRename: [
    [1, 'id', 'i32'],
    [2, 'path', 'str'],
    [3, 'new_name', 'str'],
  ],
  FileTransferSendRequest: [
    [1, 'id', 'i32'],
    [2, 'path', 'str'],
    [3, 'include_hidden', 'bool'],
    [4, 'file_num', 'i32'],
    [5, 'file_type', 'u32'],
    [6, 'skip_unreadable', 'bool'],
  ],
  FileTransferSendConfirmRequest: [
    [1, 'id', 'i32'],
    [2, 'file_num', 's32'],
    [3, 'skip', 'bool'],
    [4, 'offset_blk', 'u32'],
  ],
  FileTransferReceiveRequest: [
    [1, 'id', 'i32'],
    [2, 'path', 'str'],
    [3, 'files', '[]@FileEntry'],
    [4, 'file_num', 'i32'],
    [5, 'total_size', 'u64'],
  ],
  FileDirCreate: [
    [1, 'id', 'i32'],
    [2, 'path', 'str'],
  ],
  FileRemoveDir: [
    [1, 'id', 'i32'],
    [2, 'path', 'str'],
    [3, 'recursive', 'bool'],
  ],
  FileRemoveFile: [
    [1, 'id', 'i32'],
    [2, 'path', 'str'],
    [3, 'file_num', 'i32'],
  ],
  FileTransferCancel: [[1, 'id', 'i32']],
  FileResponse: [
    [1, 'dir', '@FileDirectory'],
    [2, 'block', '@FileTransferBlock'],
    [3, 'error', '@FileTransferError'],
    [4, 'done', '@FileTransferDone'],
    [5, 'digest', '@FileTransferDigest'],
  ],
  FileDirectory: [
    [1, 'id', 'i32'],
    [2, 'path', 'str'],
    [3, 'entries', '[]@FileEntry'],
  ],
  FileEntry: [
    [1, 'entry_type', 'u32'],
    [2, 'name', 'str'],
    [3, 'is_hidden', 'bool'],
    [4, 'size', 'u64'],
    [5, 'modified_time', 'u64'],
  ],
  FileTransferBlock: [
    [1, 'id', 'i32'],
    [2, 'file_num', 'i32'],
    [3, 'data', 'bytes'],
    [4, 'compressed', 'bool'],
    [5, 'blk_id', 'u32'],
  ],
  FileTransferError: [
    [1, 'id', 'i32'],
    [2, 'error', 'str'],
    [3, 'file_num', 'i32'],
    [4, 'is_skipped', 'bool'],
  ],
  FileTransferDone: [
    [1, 'id', 'i32'],
    [2, 'file_num', 'i32'],
  ],
  FileTransferDigest: [
    [1, 'id', 'i32'],
    [2, 'file_num', 's32'],
    [3, 'last_modified', 'u64'],
    [4, 'file_size', 'u64'],
    [5, 'is_upload', 'bool'],
    [6, 'is_identical', 'bool'],
    [7, 'transferred_size', 'u64'],
    [8, 'is_resume', 'bool'],
  ],
  // Envelope: oneof tagged fields (wire-compatible with Message's union).
  Message: [
    [3, 'signed_id', '@SignedId'],
    [4, 'public_key', '@PublicKey'],
    [5, 'test_delay', '@TestDelay'],
    [6, 'video_frame', '@VideoFrame'],
    [7, 'login_request', '@LoginRequest'],
    [8, 'login_response', '@LoginResponse'],
    [9, 'hash', '@Hash'],
    [10, 'mouse_event', '@MouseEvent'],
    [11, 'audio_frame', '@AudioFrame'],
    [12, 'cursor_data', '@CursorData'],
    [13, 'cursor_position', '@CursorPosition'],
    [14, 'cursor_id', 'u64'],
    [15, 'key_event', '@KeyEvent'],
    [16, 'clipboard', '@Clipboard'],
    [17, 'file_action', '@FileAction'],
    [18, 'file_response', '@FileResponse'],
    [19, 'misc', '@Misc'],
    [21, 'message_box', '@MessageBox'],
    [25, 'peer_info', '@PeerInfo'],
    [31, 'terminal_action', '@TerminalAction'],
    [32, 'terminal_response', '@TerminalResponse'],
    [34, 'os_login', '@OSLogin'],
  ],
}

interface CompiledField {
  n: number
  name: string
  repeated: boolean
  type: string
}

const COMPILED = new Map<string, { byNo: Map<number, CompiledField>; fields: CompiledField[] }>()

function compiled(name: string) {
  let c = COMPILED.get(name)
  if (c) return c
  const schema = SCHEMAS[name]
  if (!schema) throw new Error(`Unknown protobuf schema: ${name}`)
  const byNo = new Map<number, CompiledField>()
  const fields: CompiledField[] = []
  for (const [n, fieldName, rawType] of schema) {
    const repeated = rawType.startsWith('[]')
    const type = repeated ? rawType.slice(2) : rawType
    const f: CompiledField = { n, name: fieldName, repeated, type }
    byNo.set(n, f)
    fields.push(f)
  }
  c = { byNo, fields }
  COMPILED.set(name, c)
  return c
}

function isScalarVarint(type: string): boolean {
  return type === 'u32' || type === 'i32' || type === 'u64' || type === 's32' || type === 'bool'
}

// ---------------------------------------------------------------------- encoding
class Writer {
  private chunks: Buffer[] = []
  private len = 0
  push(b: Buffer) {
    this.chunks.push(b)
    this.len += b.length
  }
  varint(v: number | bigint) {
    let x = typeof v === 'bigint' ? v : BigInt(Math.trunc(v))
    if (x < 0n) x = BigInt.asUintN(64, x)
    const out: number[] = []
    while (x > 0x7fn) {
      out.push(Number(x & 0x7fn) | 0x80)
      x >>= 7n
    }
    out.push(Number(x))
    this.push(Buffer.from(out))
  }
  tag(no: number, wire: number) {
    this.varint((no << 3) | wire)
  }
  bytes(b: Buffer) {
    this.varint(b.length)
    this.push(b)
  }
  concat(): Buffer {
    return Buffer.concat(this.chunks, this.len)
  }
  get length() {
    return this.len
  }
}

function zigzagEncode(v: number): number {
  return ((v << 1) ^ (v >> 31)) >>> 0
}

function encodeInto(w: Writer, schemaName: string, obj: Record<string, any>): void {
  const c = compiled(schemaName)
  for (const f of c.fields) {
    const val = obj[f.name]
    if (val === undefined || val === null) continue
    if (f.repeated) {
      const arr: any[] = Array.isArray(val) ? val : [val]
      if (!arr.length) continue
      if (isScalarVarint(f.type)) {
        // proto3 packed repeated scalar
        const pw = new Writer()
        for (const item of arr) writeScalar(pw, f.type, item)
        w.tag(f.n, 2)
        w.bytes(pw.concat())
      } else {
        for (const item of arr) writeField(w, f, item)
      }
    } else {
      writeField(w, f, val)
    }
  }
}

function writeScalar(w: Writer, type: string, val: any): void {
  switch (type) {
    case 'bool':
      w.varint(val ? 1 : 0)
      break
    case 's32':
      w.varint(zigzagEncode(Number(val)))
      break
    case 'i32':
      w.varint(Number(val))
      break
    case 'u32':
      w.varint(Number(val) >>> 0)
      break
    case 'u64':
      w.varint(BigInt(Math.trunc(Number(val))))
      break
    default:
      w.varint(Number(val))
  }
}

function writeField(w: Writer, f: CompiledField, val: any): void {
  const t = f.type
  if (isScalarVarint(t)) {
    w.tag(f.n, 0)
    writeScalar(w, t, val)
  } else if (t === 'f64') {
    w.tag(f.n, 1)
    const b = Buffer.alloc(8)
    b.writeDoubleLE(Number(val), 0)
    w.push(b)
  } else if (t === 'str') {
    w.tag(f.n, 2)
    w.bytes(Buffer.from(String(val), 'utf8'))
  } else if (t === 'bytes') {
    const b = Buffer.isBuffer(val) ? val : Buffer.from(val as Uint8Array)
    w.tag(f.n, 2)
    w.bytes(b)
  } else if (t.startsWith('@')) {
    const sub = encode(t.slice(1), val)
    w.tag(f.n, 2)
    w.bytes(sub)
  } else {
    throw new Error(`Unsupported protobuf field type: ${t}`)
  }
}

export function encode(schemaName: string, obj: Record<string, any>): Buffer {
  const w = new Writer()
  encodeInto(w, schemaName, obj)
  return w.concat()
}

// ---------------------------------------------------------------------- decoding
class Reader {
  pos = 0
  constructor(readonly buf: Buffer) {}
  get done() {
    return this.pos >= this.buf.length
  }
  varintBig(): bigint {
    let result = 0n
    let shift = 0n
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.buf.length) throw new Error('truncated varint')
      const b = this.buf[this.pos++]
      result |= BigInt(b & 0x7f) << shift
      if ((b & 0x80) === 0) return result
      shift += 7n
    }
    throw new Error('varint too long')
  }
  varint(): number {
    return Number(this.varintBig() & 0xffffffffffffffffn)
  }
  bytes(): Buffer {
    const len = this.varint()
    if (len < 0 || this.pos + len > this.buf.length) throw new Error('truncated length-delimited field')
    const out = this.buf.subarray(this.pos, this.pos + len)
    this.pos += len
    return out
  }
  skip(wire: number): void {
    if (wire === 0) this.varintBig()
    else if (wire === 1) this.pos += 8
    else if (wire === 2) this.bytes()
    else if (wire === 5) this.pos += 4
    else throw new Error(`unsupported wire type ${wire}`)
    if (this.pos > this.buf.length) throw new Error('truncated field')
  }
}

function scalarFromVarint(type: string, v: bigint): any {
  switch (type) {
    case 'bool':
      return v !== 0n
    case 's32': {
      const z = (v >> 1n) ^ -(v & 1n)
      return Number(z)
    }
    case 'i32':
      return Number(BigInt.asIntN(32, v))
    case 'u32':
      return Number(v & 0xffffffffn)
    case 'u64':
      return Number(v & 0xffffffffffffffffn)
    default:
      return Number(v)
  }
}

function decodeInto(schemaName: string, buf: Buffer): Record<string, any> {
  const c = compiled(schemaName)
  const out: Record<string, any> = {}
  const r = new Reader(buf)
  while (!r.done) {
    const tag = r.varint()
    const no = tag >>> 3
    const wire = tag & 7
    const f = c.byNo.get(no)
    if (!f) {
      r.skip(wire)
      continue
    }
    if (f.repeated) {
      if (isScalarVarint(f.type)) {
        if (!Array.isArray(out[f.name])) out[f.name] = []
        if (wire === 2) {
          const packed = new Reader(r.bytes())
          while (!packed.done) out[f.name].push(scalarFromVarint(f.type, packed.varintBig()))
        } else if (wire === 0) {
          out[f.name].push(scalarFromVarint(f.type, r.varintBig()))
        } else {
          r.skip(wire)
        }
      } else {
        if (!Array.isArray(out[f.name])) out[f.name] = []
        out[f.name].push(readValue(r, f, wire))
      }
    } else {
      out[f.name] = readValue(r, f, wire)
    }
  }
  return out
}

function readValue(r: Reader, f: CompiledField, wire: number): any {
  const t = f.type
  if (isScalarVarint(t)) {
    if (wire !== 0) {
      r.skip(wire)
      return undefined
    }
    return scalarFromVarint(t, r.varintBig())
  }
  if (t === 'f64') {
    if (wire !== 1) {
      r.skip(wire)
      return undefined
    }
    const v = r.buf.readDoubleLE(r.pos)
    r.pos += 8
    return v
  }
  if (t === 'str') {
    if (wire !== 2) {
      r.skip(wire)
      return undefined
    }
    return r.bytes().toString('utf8')
  }
  if (t === 'bytes') {
    if (wire !== 2) {
      r.skip(wire)
      return undefined
    }
    return Buffer.from(r.bytes())
  }
  if (t.startsWith('@')) {
    if (wire !== 2) {
      r.skip(wire)
      return undefined
    }
    return decodeInto(t.slice(1), r.bytes())
  }
  r.skip(wire)
  return undefined
}

export function decode(schemaName: string, buf: Buffer): Record<string, any> {
  return decodeInto(schemaName, buf)
}

/** Return the single set oneof key (if any) of a decoded message object. */
export function unionOf(obj: Record<string, any> | undefined | null): [string, any] | null {
  if (!obj) return null
  for (const k of Object.keys(obj)) {
    if (obj[k] !== undefined) return [k, obj[k]]
  }
  return null
}

// ---------------------------------------------------------------------- domain constants
export const NAT_TYPE = { UNKNOWN: 0, ASYMMETRIC: 1, SYMMETRIC: 2 } as const
export const CONN_TYPE = { DEFAULT: 0, FILE_TRANSFER: 1, PORT_FORWARD: 2, RDP: 3, VIEW_CAMERA: 4, TERMINAL: 5 } as const
export const PUNCH_FAILURE = { ID_NOT_EXIST: 0, OFFLINE: 2, LICENSE_MISMATCH: 3, LICENSE_OVERUSE: 4 } as const

export const KEYBOARD_MODE = { LEGACY: 0, MAP: 1, TRANSLATE: 2, AUTO: 3 } as const

export const CONTROL_KEY = {
  Unknown: 0,
  Alt: 1,
  Backspace: 2,
  CapsLock: 3,
  Control: 4,
  Delete: 5,
  DownArrow: 6,
  End: 7,
  Escape: 8,
  F1: 9,
  F10: 10,
  F11: 11,
  F12: 12,
  F2: 13,
  F3: 14,
  F4: 15,
  F5: 16,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  Home: 21,
  LeftArrow: 22,
  Meta: 23,
  Option: 24,
  PageDown: 25,
  PageUp: 26,
  Return: 27,
  RightArrow: 28,
  Shift: 29,
  Space: 30,
  Tab: 31,
  UpArrow: 32,
  Numpad0: 33,
  Numpad1: 34,
  Numpad2: 35,
  Numpad3: 36,
  Numpad4: 37,
  Numpad5: 38,
  Numpad6: 39,
  Numpad7: 40,
  Numpad8: 41,
  Numpad9: 42,
  Cancel: 43,
  Clear: 44,
  Menu: 45,
  Pause: 46,
  Kana: 47,
  Hangul: 48,
  Junja: 49,
  Final: 50,
  Hanja: 51,
  Kanji: 52,
  Convert: 53,
  Select: 54,
  Print: 55,
  Execute: 56,
  Snapshot: 57,
  Insert: 58,
  Help: 59,
  Sleep: 60,
  Separator: 61,
  Scroll: 62,
  NumLock: 63,
  RWin: 64,
  Apps: 65,
  Multiply: 66,
  Add: 67,
  Subtract: 68,
  Decimal: 69,
  Divide: 70,
  Equals: 71,
  NumpadEnter: 72,
  RShift: 73,
  RControl: 74,
  RAlt: 75,
  CtrlAltDel: 100,
  LockScreen: 101,
} as const
