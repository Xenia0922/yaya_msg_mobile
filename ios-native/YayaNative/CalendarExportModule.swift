import EventKit
import Foundation
import React

@objc(CalendarExport)
final class CalendarExportModule: NSObject {
  private let store = EKEventStore()

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func requestWritePermission(_ completion: @escaping (Bool, Error?) -> Void) {
    if #available(iOS 17.0, *) {
      store.requestWriteOnlyAccessToEvents { granted, error in
        completion(granted, error)
      }
    } else {
      store.requestAccess(to: .event) { granted, error in
        completion(granted, error)
      }
    }
  }

  @objc(insertEvent:startMs:endMs:location:description:allDay:resolver:rejecter:)
  func insertEvent(
    _ title: String,
    startMs: Double,
    endMs: Double,
    location: String,
    description: String,
    allDay: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedTitle.isEmpty, startMs > 0 else {
      reject("E_PARAM", "日历事件标题或开始时间无效", nil)
      return
    }
    requestWritePermission { [weak self] granted, error in
      guard let self else {
        reject("E_CANCELLED", "模块已销毁", nil)
        return
      }
      if !granted {
        reject("E_PERMISSION", error?.localizedDescription ?? "未获得系统日历写入权限", error)
        return
      }
      let event = EKEvent(eventStore: self.store)
      event.title = trimmedTitle
      let startDate = Date(timeIntervalSince1970: startMs / 1000.0)
      let safeEndMs = endMs > startMs ? endMs : (startMs + 3_600_000.0)
      event.startDate = startDate
      event.endDate = Date(timeIntervalSince1970: safeEndMs / 1000.0)
      event.isAllDay = allDay
      if !location.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        event.location = location
      }
      if !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        event.notes = description
      }
      event.calendar = self.store.defaultCalendarForNewEvents
      do {
        try self.store.save(event, span: .thisEvent)
        resolve(true)
      } catch {
        reject("E_CALENDAR", error.localizedDescription, error)
      }
    }
  }
}
