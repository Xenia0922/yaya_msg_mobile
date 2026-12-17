import Foundation
import React

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

@objc(BiliLoginModule)
final class BiliLoginModule: NSObject {
  private static let desktopUserAgent =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private static func isAllowedTicketUrl(_ url: URL) -> Bool {
    guard url.scheme?.lowercased() == "https",
          let host = url.host?.lowercased(),
          !host.isEmpty else {
      return false
    }
    return host == "bilibili.com"
      || host.hasSuffix(".bilibili.com")
      || host == "biligame.com"
      || host.hasSuffix(".biligame.com")
      || host == "b23.tv"
  }

  private static func parseSetCookieHeader(_ rawHeader: String, into pairs: inout [String: String]) {
    // Split combined Set-Cookie header only at boundaries before "<name>=" (not commas inside Expires=Wed, ...)
    let nsRaw = rawHeader as NSString
    let regex = try? NSRegularExpression(pattern: #",\s*(?=[^;,=]+=)"#)
    let splitPositions = regex?.matches(in: rawHeader, range: NSRange(location: 0, length: nsRaw.length))
      .map(\.range) ?? []

    var chunks: [String] = []
    var cursor = 0
    for range in splitPositions {
      if range.location >= cursor {
        chunks.append(nsRaw.substring(with: NSRange(location: cursor, length: range.location - cursor)))
        cursor = range.location + range.length
      }
    }
    if cursor <= nsRaw.length {
      chunks.append(nsRaw.substring(from: cursor))
    }

    for chunk in chunks {
      let kvPart = chunk.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false).first
        .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
      guard let eqIdx = kvPart.firstIndex(of: "=") else { continue }
      let name = String(kvPart[..<eqIdx]).trimmingCharacters(in: .whitespacesAndNewlines)
      let value = String(kvPart[kvPart.index(after: eqIdx)...]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !name.isEmpty {
        pairs[name] = value
      }
    }
  }

  @objc(fetchTicket:resolver:rejecter:)
  func fetchTicket(
    _ crossDomainUrl: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let trimmed = crossDomainUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty {
      reject("E_TICKET_URL", "ticket url empty", nil)
      return
    }
    guard let url = URL(string: trimmed) else {
      reject("E_TICKET_URL", "无效的 B站登录回调地址", nil)
      return
    }
    guard Self.isAllowedTicketUrl(url) else {
      reject("E_TICKET_URL", "ticket url not allowed", nil)
      return
    }

    let config = URLSessionConfiguration.ephemeral
    config.httpCookieAcceptPolicy = .always
    config.httpShouldSetCookies = true
    let storage = HTTPCookieStorage()
    config.httpCookieStorage = storage
    config.timeoutIntervalForRequest = 15

    let delegate = NoRedirectDelegate()
    let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)

    var req = URLRequest(url: url)
    req.httpMethod = "GET"
    req.setValue(Self.desktopUserAgent, forHTTPHeaderField: "User-Agent")
    req.setValue("https://www.bilibili.com/", forHTTPHeaderField: "Referer")

    session.dataTask(with: req) { _, response, error in
      defer { session.invalidateAndCancel() }
      if let error {
        reject("E_FETCH_TICKET", "ticket request failed: \(error.localizedDescription)", error)
        return
      }
      var pairs: [String: String] = [:]
      if let http = response as? HTTPURLResponse {
        var stringFields: [String: String] = [:]
        for (rawKey, rawVal) in http.allHeaderFields {
          if let k = rawKey as? String, let v = rawVal as? String {
            stringFields[k] = v
          }
        }
        if let respUrl = http.url {
          for cookie in HTTPCookie.cookies(withResponseHeaderFields: stringFields, for: respUrl) {
            pairs[cookie.name] = cookie.value
          }
        }
        for (k, v) in stringFields where k.lowercased() == "set-cookie" {
          Self.parseSetCookieHeader(v, into: &pairs)
        }
      }
      for cookie in storage.cookies ?? [] {
        pairs[cookie.name] = cookie.value
      }
      if pairs.isEmpty {
        reject("E_COOKIE", "未获取到 B站登录 Cookie", nil)
        return
      }
      let cookieHeader = pairs.map { "\($0.key)=\($0.value)" }.joined(separator: "; ")
      resolve(cookieHeader)
    }.resume()
  }
}
