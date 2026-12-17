import Foundation
import Security
import zlib

enum NimProtocol {
  static let androidSdkVersion = 92110
  static let androidSdkHumanVersion = "9.21.10"
  static let androidUserAgent = "Native/9.21.10.14184"
  static let appVersionField = "8.0.0"
  static let androidPackageName = "com.seine48.app"
  static let rsaKeyVersion = 0

  private static let rsaPublicKeyB64 =
    "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCBxLuL8+xpQSddSnSvPkvNOHdcr5Euqw+kkOSzO/buDMheCfFILRC/v5+nv8BsL7/YZWVpDA8sIBTxfNRqSCu0uLjlbJqT/sMnPT1xxdQrkb1HSnuSyTbZbqaInQ13tBE2SfcAhsQZJJ1hKQSE2QyKOMxQPhP583qcsIhDbdExvwIDAQAB"

  private static let dohLock = NSLock()
  private static var dohCache: [String: (ip: String, expiresAt: TimeInterval)] = [:]
  private static let dohTtlSec: TimeInterval = 5 * 60

  private static let publicKey: SecKey? = {
    guard let spki = Data(base64Encoded: rsaPublicKeyB64) else { return nil }
    let pkcs1 = stripSpkiHeader(spki) ?? spki
    let attrs: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
      kSecAttrKeyClass as String: kSecAttrKeyClassPublic,
      kSecAttrKeySizeInBits as String: 1024,
    ]
    if let key = SecKeyCreateWithData(pkcs1 as CFData, attrs as CFDictionary, nil) {
      return key
    }
    return SecKeyCreateWithData(spki as CFData, attrs as CFDictionary, nil)
  }()

  private static func stripSpkiHeader(_ der: Data) -> Data? {
    let bytes = [UInt8](der)
    // Locate ASN.1 BIT STRING (0x03) carrying the inner PKCS#1 SEQUENCE (0x30) after 0x00 unused-bits byte
    guard bytes.count > 26 else { return nil }
    for idx in 15 ..< min(bytes.count - 4, 32) {
      if bytes[idx] == 0x03 {
        var pos = idx + 1
        let lenByte = bytes[pos]
        pos += 1
        if (lenByte & 0x80) != 0 {
          let lenCount = Int(lenByte & 0x7f)
          pos += lenCount
        }
        if pos + 1 < bytes.count && bytes[pos] == 0x00 && bytes[pos + 1] == 0x30 {
          return Data(bytes[(pos + 1)...])
        }
      }
    }
    return nil
  }

  struct Varint {
    let value: Int
    let size: Int
  }

  struct Packet {
    let serviceId: Int
    let commandId: Int
    let serial: Int
    let resultCode: Int
    let body: Data
    let frameSize: Int
  }

  static func encodeVarint(_ value: UInt64) -> Data {
    var v = value
    var out = Data()
    out.reserveCapacity(5)
    repeat {
      var byte = UInt8(v & 0x7f)
      v >>= 7
      if v != 0 { byte |= 0x80 }
      out.append(byte)
    } while v != 0
    return out
  }

  static func readVarint(_ buffer: Data, offset: Int = 0, length: Int? = nil) -> Varint? {
    let limit = min(buffer.count, length ?? buffer.count)
    if offset < 0 || limit <= offset || offset >= buffer.count { return nil }
    var value: UInt64 = 0
    var shift: UInt64 = 0
    var index = offset
    let end = min(limit, offset + 5)
    while index < end {
      let byte = UInt64(buffer[index])
      value |= (byte & 0x7f) << shift
      if (byte & 0x80) == 0 {
        if value > UInt64(Int32.max) { return nil }
        return Varint(value: Int(value), size: index - offset + 1)
      }
      shift += 7
      index += 1
    }
    return nil
  }

  static func encodeBytes(_ value: Data) -> Data {
    var out = encodeVarint(UInt64(value.count))
    out.append(value)
    return out
  }

  static func encodeBytes(_ value: String) -> Data {
    return encodeBytes(Data(value.utf8))
  }

  static func encodeProperties(_ input: [Int: CustomStringConvertible?]) -> Data {
    let entries = input
      .compactMap { k, v -> (Int, String)? in
        guard let v else { return nil }
        let s = v.description
        return s.isEmpty ? nil : (k, s)
      }
      .sorted { $0.0 < $1.0 }
    var out = encodeVarint(UInt64(entries.count))
    for (key, value) in entries {
      out.append(encodeVarint(UInt64(key)))
      out.append(encodeBytes(value))
    }
    return out
  }

  static func decodeProperties(_ buffer: Data) -> [Int: String] {
    var props: [Int: String] = [:]
    guard let count = readVarint(buffer, offset: 0, length: buffer.count),
          count.value >= 0, count.value <= 4096 else {
      return props
    }
    var offset = count.size
    for _ in 0 ..< count.value {
      guard let key = readVarint(buffer, offset: offset, length: buffer.count), key.value >= 0 else { break }
      offset += key.size
      guard let len = readVarint(buffer, offset: offset, length: buffer.count) else { break }
      offset += len.size
      if len.value < 0 || len.value > buffer.count || offset > buffer.count - len.value { break }
      let slice = buffer.subdata(in: offset ..< (offset + len.value))
      props[key.value] = String(data: slice, encoding: .utf8) ?? ""
      offset += len.value
    }
    return props
  }

  static func decodePropertyMapAt(_ buf: Data, startOffset: Int) -> ([Int: String], Int)? {
    guard let count = readVarint(buf, offset: startOffset, length: buf.count),
          count.value >= 0, count.value <= 2048 else {
      return nil
    }
    var offset = startOffset + count.size
    var map: [Int: String] = [:]
    map.reserveCapacity(count.value)
    for _ in 0 ..< count.value {
      guard let key = readVarint(buf, offset: offset, length: buf.count), key.value >= 0 else { break }
      offset += key.size
      guard let len = readVarint(buf, offset: offset, length: buf.count) else { break }
      offset += len.size
      if len.value < 0 || len.value > buf.count || offset > buf.count - len.value { break }
      let slice = buf.subdata(in: offset ..< (offset + len.value))
      map[key.value] = String(data: slice, encoding: .utf8) ?? ""
      offset += len.value
    }
    return (map, offset)
  }

  static func decodePropertyList(_ buf: Data) -> [[Int: String]] {
    guard let count = readVarint(buf, offset: 0, length: buf.count),
          count.value > 0, count.value <= 2048 else {
      return []
    }
    var offset = count.size
    var out: [[Int: String]] = []
    out.reserveCapacity(count.value)
    for _ in 0 ..< count.value {
      if offset >= buf.count { break }
      guard let (entry, nextOffset) = decodePropertyMapAt(buf, startOffset: offset) else { break }
      out.append(entry)
      offset = nextOffset
    }
    return out
  }

  static func makePacket(serviceId: Int, commandId: Int, serial: Int, body: Data = Data(), tag: Int = 0) -> Data {
    var payload = Data(capacity: 5 + body.count)
    payload.append(UInt8(serviceId & 0xff))
    payload.append(UInt8(commandId & 0xff))
    payload.append(UInt8(serial & 0xff))
    payload.append(UInt8((serial >> 8) & 0xff))
    payload.append(UInt8(tag & 0xff))
    payload.append(body)
    var frame = encodeVarint(UInt64(payload.count))
    frame.append(payload)
    return frame
  }

  static func decodePacket(_ raw: Data, embedded: Bool = false) -> Packet? {
    guard let frameLength = readVarint(raw, offset: 0, length: raw.count), frameLength.value >= 0 else {
      return nil
    }
    if !embedded {
      if frameLength.value < 5 || frameLength.value > raw.count - frameLength.size { return nil }
    } else if raw.count - frameLength.size < 5 {
      return nil
    }

    var offset = frameLength.size
    let serviceId = Int(raw[offset])
    let commandId = Int(raw[offset + 1])
    let serial = Int(raw[offset + 2]) | (Int(raw[offset + 3]) << 8)
    let tag = Int(raw[offset + 4])
    offset += 5

    var resultCode = 200
    if (tag & 2) != 0 {
      if offset + 2 > raw.count { return nil }
      resultCode = Int(raw[offset]) | (Int(raw[offset + 1]) << 8)
      offset += 2
    }

    let declaredEnd = (frameLength.value > raw.count - frameLength.size)
      ? raw.count
      : (frameLength.size + frameLength.value)
    let packetEnd = embedded ? raw.count : min(raw.count, declaredEnd)
    if offset > packetEnd { return nil }
    var body = raw.subdata(in: offset ..< packetEnd)

    if (tag & 1) != 0 {
      if body.count < 4 { return nil }
      let expected = Int(body[0]) | (Int(body[1]) << 8) | (Int(body[2]) << 16) | (Int(body[3]) << 24)
      guard let inflated = inflateZlib(body.subdata(in: 4 ..< body.count)), inflated.count == expected else {
        return nil
      }
      body = inflated
    }
    return Packet(
      serviceId: serviceId,
      commandId: commandId,
      serial: serial,
      resultCode: resultCode,
      body: body,
      frameSize: declaredEnd
    )
  }

  static func inflateZlib(_ data: Data) -> Data? {
    let maxOutput = 8 * 1024 * 1024
    guard !data.isEmpty else { return Data() }
    var stream = z_stream()
    let initStatus = inflateInit_(&stream, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
    guard initStatus == Z_OK else { return nil }
    defer { inflateEnd(&stream) }

    var output = Data()
    output.reserveCapacity(min(maxOutput, max(data.count * 4, 64)))
    var chunk = [UInt8](repeating: 0, count: 4096)

    let ok: Bool = data.withUnsafeBytes { rawBuf in
      guard let base = rawBuf.bindMemory(to: Bytef.self).baseAddress else { return false }
      stream.next_in = UnsafeMutablePointer(mutating: base)
      stream.avail_in = uInt(data.count)

      while true {
        let produced: Int = chunk.withUnsafeMutableBytes { outBuf in
          stream.next_out = outBuf.bindMemory(to: Bytef.self).baseAddress
          stream.avail_out = uInt(4096)
          let status = zlib.inflate(&stream, Z_NO_FLUSH)
          let count = 4096 - Int(stream.avail_out)
          if status == Z_STREAM_END { return count }
          if status == Z_OK { return count }
          return -1
        }
        if produced < 0 { return false }
        if produced > 0 {
          if output.count + produced > maxOutput { return false }
          output.append(chunk, count: produced)
        }
        if stream.avail_in == 0 && produced == 0 { break }
      }
      return true
    }
    return ok ? output : nil
  }

  final class Rc4Stream {
    private var state: [UInt8]
    private var x: Int = 0
    private var y: Int = 0

    init(key: Data) {
      precondition(!key.isEmpty, "聊天室加密密钥无效")
      var s = (0 ..< 256).map { UInt8($0) }
      var cursor = 0
      let keyBytes = [UInt8](key)
      for idx in 0 ..< 256 {
        cursor = (cursor + Int(s[idx]) + Int(keyBytes[idx % keyBytes.count])) & 0xff
        s.swapAt(idx, cursor)
      }
      self.state = s
    }

    func apply(_ input: Data) -> Data {
      guard !input.isEmpty else { return Data() }
      var out = [UInt8](repeating: 0, count: input.count)
      input.withUnsafeBytes { buf in
        let src = buf.bindMemory(to: UInt8.self)
        for idx in 0 ..< input.count {
          x = (x + 1) & 0xff
          y = (y + Int(state[x])) & 0xff
          state.swapAt(x, y)
          let k = state[(Int(state[x]) + Int(state[y])) & 0xff]
          out[idx] = src[idx] ^ k
        }
      }
      return Data(out)
    }
  }

  static func encryptHandshakePayload(_ payload: Data) throws -> Data {
    guard let key = publicKey else {
      throw NSError(domain: "NimProtocol", code: -1, userInfo: [NSLocalizedDescriptionKey: "RSA 公钥初始化失败"])
    }
    var out = Data()
    var offset = 0
    while offset < payload.count {
      let size = min(117, payload.count - offset)
      let chunk = payload.subdata(in: offset ..< (offset + size))
      var err: Unmanaged<CFError>?
      guard let encrypted = SecKeyCreateEncryptedData(key, .rsaEncryptionPKCS1, chunk as CFData, &err) as Data? else {
        throw err?.takeRetainedValue() ?? NSError(domain: "NimProtocol", code: -2, userInfo: [NSLocalizedDescriptionKey: "RSA 加密失败"])
      }
      out.append(encrypted)
      offset += size
    }
    return out
  }

  static func littleEndianInt32(_ value: Int32) -> Data {
    var v = value.littleEndian
    return Data(bytes: &v, count: 4)
  }

  static func littleEndianInt64(_ value: Int64) -> Data {
    var v = value.littleEndian
    return Data(bytes: &v, count: 8)
  }

  static func randomBytes(_ count: Int) -> Data {
    var data = Data(count: count)
    _ = data.withUnsafeMutableBytes { ptr in
      SecRandomCopyBytes(kSecRandomDefault, count, ptr.baseAddress!)
    }
    return data
  }

  static func isSyntheticOrBogonIpv4(_ ip: String) -> Bool {
    let parts = ip.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".")
    guard parts.count == 4,
          let a = Int(parts[0]), let b = Int(parts[1]),
          let c = Int(parts[2]), let d = Int(parts[3]),
          (0...255).contains(a), (0...255).contains(b),
          (0...255).contains(c), (0...255).contains(d) else {
      return false
    }
    return a == 0 || a == 10 || a == 28 || a == 127 ||
      (a == 100 && (64...127).contains(b)) ||
      (a == 169 && b == 254) ||
      (a == 172 && (16...31).contains(b)) ||
      (a == 192 && b == 168) ||
      (a == 198 && (b == 18 || b == 19)) ||
      a >= 224
  }

  static func isIpv4Literal(_ host: String) -> Bool {
    let parts = host.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".")
    return parts.count == 4 && parts.allSatisfy { Int($0).map { (0...255).contains($0) } == true }
  }

  static func syncHttpGet(_ urlString: String, timeoutSec: TimeInterval = 15, headers: [String: String] = [:]) -> Data? {
    guard let url = URL(string: urlString) else { return nil }
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeoutSec)
    req.httpMethod = "GET"
    for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
    let sem = DispatchSemaphore(value: 0)
    var resultData: Data?
    let task = URLSession.shared.dataTask(with: req) { data, _, _ in
      resultData = data
      sem.signal()
    }
    task.resume()
    _ = sem.wait(timeout: .now() + timeoutSec + 1.0)
    return resultData
  }

  static func resolveRealIpv4(_ host: String) -> String? {
    let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return nil }
    if isIpv4Literal(trimmed) { return trimmed }

    let now = Date().timeIntervalSince1970
    dohLock.lock()
    if let cached = dohCache[trimmed], now < cached.expiresAt {
      dohLock.unlock()
      return cached.ip
    }
    dohLock.unlock()

    let urls = [
      "https://dns.alidns.com/resolve?name=\(trimmed)&type=1",
      "https://doh.pub/dns-query?name=\(trimmed)&type=1",
    ]
    for dohUrl in urls {
      guard let data = syncHttpGet(dohUrl, timeoutSec: 4, headers: ["Accept": "application/dns-json"]),
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let answers = json["Answer"] as? [[String: Any]] else {
        continue
      }
      for ans in answers {
        guard (ans["type"] as? Int) == 1,
              let ip = (ans["data"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              isIpv4Literal(ip), !isSyntheticOrBogonIpv4(ip) else {
          continue
        }
        dohLock.lock()
        dohCache[trimmed] = (ip, now + dohTtlSec)
        dohLock.unlock()
        return ip
      }
    }
    return nil
  }

  static func nowMs() -> Int64 {
    return Int64(Date().timeIntervalSince1970 * 1000.0)
  }
}
