import Foundation
import React
import UserNotifications

@objc(LocalReminder)
final class LocalReminderModule: NSObject, UNUserNotificationCenterDelegate {
  private static let prefix = "yaya_reminder_"

  private let stateLock = NSLock()
  private var inForeground = false
  private var foregroundRoute = ""
  private var foregroundMemberId = ""
  private var foregroundServerId = ""
  private var delegateInstalled = false
  private weak var previousDelegate: UNUserNotificationCenterDelegate?

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func notificationId(_ rawId: String) -> String {
    return Self.prefix + rawId.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func isRoomRouteName(_ routeName: String) -> Bool {
    let route = routeName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return route.contains("room") || route.contains("chat")
  }

  private func ensureDelegateInstalled() {
    let install = {
      let center = UNUserNotificationCenter.current()
      self.stateLock.lock()
      let alreadyInstalled = self.delegateInstalled
      if !alreadyInstalled {
        if let existing = center.delegate, existing !== self {
          self.previousDelegate = existing
        }
        center.delegate = self
        self.delegateInstalled = true
      }
      self.stateLock.unlock()
    }
    if Thread.isMainThread {
      install()
    } else {
      DispatchQueue.main.async(execute: install)
    }
  }

  @objc(setForegroundContext:routeName:memberId:serverId:)
  func setForegroundContext(
    _ inForeground: Bool,
    routeName: String,
    memberId: String,
    serverId: String
  ) {
    ensureDelegateInstalled()
    let cleanRoute = routeName.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanMemberId = memberId.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanServerId = serverId.trimmingCharacters(in: .whitespacesAndNewlines)
    stateLock.lock()
    self.inForeground = inForeground
    self.foregroundRoute = cleanRoute
    if Self.isRoomRouteName(cleanRoute) {
      self.foregroundMemberId = cleanMemberId
      self.foregroundServerId = cleanServerId
    } else {
      self.foregroundMemberId = ""
      self.foregroundServerId = ""
    }
    stateLock.unlock()
  }

  private func shouldSuppressForegroundNotification(_ notification: UNNotification) -> Bool {
    stateLock.lock()
    let active = inForeground
    let route = foregroundRoute
    let fgMember = foregroundMemberId
    let fgServer = foregroundServerId
    stateLock.unlock()

    guard active else { return false }
    let userInfo = notification.request.content.userInfo
    if let suppress = userInfo["suppressInForeground"] as? Bool, suppress {
      return true
    }
    let memberId = (userInfo["memberId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let serverId = (userInfo["serverId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if Self.isRoomRouteName(route) {
      if !memberId.isEmpty && !fgMember.isEmpty && memberId == fgMember {
        return true
      }
      if !serverId.isEmpty && !fgServer.isEmpty && serverId == fgServer {
        return true
      }
    }
    return false
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let ident = notification.request.identifier
    if !ident.hasPrefix(Self.prefix) {
      stateLock.lock()
      let prev = previousDelegate
      stateLock.unlock()
      if let prev = prev,
         prev.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:))) {
        prev.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: completionHandler)
        return
      }
      completionHandler([.banner, .list, .sound])
      return
    }
    if shouldSuppressForegroundNotification(notification) {
      completionHandler([])
      return
    }
    stateLock.lock()
    let route = foregroundRoute.lowercased()
    let active = inForeground
    stateLock.unlock()
    if active && (route.contains("player") || route.contains("live")) {
      completionHandler([.banner, .list])
      return
    }
    completionHandler([.banner, .list, .sound])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    stateLock.lock()
    let prev = previousDelegate
    stateLock.unlock()
    if let prev = prev,
       prev.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:didReceive:withCompletionHandler:))) {
      prev.userNotificationCenter?(center, didReceive: response, withCompletionHandler: completionHandler)
      return
    }
    completionHandler()
  }

  @objc(scheduleReminder:triggerAtMs:title:body:resolver:rejecter:)
  func scheduleReminder(
    _ id: String,
    triggerAtMs: Double,
    title: String,
    body: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let key = id.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty else {
      resolve(false)
      return
    }
    let delaySec = (triggerAtMs / 1000.0) - Date().timeIntervalSince1970
    guard delaySec > 1.0 else {
      resolve(false)
      return
    }
    ensureDelegateInstalled()
    let center = UNUserNotificationCenter.current()
    center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
      if !granted {
        if let error {
          reject("E_PERMISSION", error.localizedDescription, error)
        } else {
          resolve(false)
        }
        return
      }
      let content = UNMutableNotificationContent()
      content.title = title.isEmpty ? "牙牙消息提醒" : title
      content.body = body
      content.sound = .default

      let triggerDate = Date(timeIntervalSince1970: triggerAtMs / 1000.0)
      let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: triggerDate)
      let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
      let req = UNNotificationRequest(identifier: self.notificationId(key), content: content, trigger: trigger)
      center.add(req) { addErr in
        if let addErr {
          reject("E_REMINDER", addErr.localizedDescription, addErr)
        } else {
          resolve(true)
        }
      }
    }
  }

  @objc(cancelReminder:resolver:rejecter:)
  func cancelReminder(
    _ id: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let ident = notificationId(id)
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: [ident])
    center.removeDeliveredNotifications(withIdentifiers: [ident])
    resolve(true)
  }

  @objc(cancelAllReminders:rejecter:)
  func cancelAllReminders(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let center = UNUserNotificationCenter.current()
    center.getPendingNotificationRequests { requests in
      let ids = requests.map(\.identifier).filter { $0.hasPrefix(Self.prefix) }
      if !ids.isEmpty {
        center.removePendingNotificationRequests(withIdentifiers: ids)
      }
      resolve(true)
    }
  }
}
