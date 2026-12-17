import Foundation
import React
import UserNotifications

@objc(LocalReminder)
final class LocalReminderModule: NSObject {
  private static let prefix = "yaya_reminder_"

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func notificationId(_ rawId: String) -> String {
    return Self.prefix + rawId.trimmingCharacters(in: .whitespacesAndNewlines)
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
