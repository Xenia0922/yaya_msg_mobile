package com.yk1z.yayamsg.push

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushNotificationDeduplicatorTest {

  @Test
  fun crossSourceRoomMessagesDedupeAcrossFormatsAndCatchUpDelay() {
    val deduper = PushNotificationDeduplicator()
    val t0 = 1_700_000_000_000L

    // 1. GlobalFeed [表情消息] vs QChat [表情] (different msgType & preview strings)
    assertTrue(
      deduper.shouldNotifyRoomMessage(
        serverId = "1001",
        isSmallRoom = false,
        isOwner = true,
        senderId = "u1",
        msgKind = "",
        snippet = "[表情消息]",
        msgTimeMs = t0,
        source = "globalfeed",
        isCatchUp = false,
        nowMs = t0,
      ),
    )
    assertFalse(
      deduper.shouldNotifyRoomMessage(
        serverId = "1001",
        isSmallRoom = false,
        isOwner = true,
        senderId = "acc1",
        msgKind = "emoji",
        snippet = "[表情]",
        msgTimeMs = t0 + 25_000L,
        source = "qchat",
        isCatchUp = true,
        nowMs = t0 + 5L * 60_000L, // 5 min later catch-up (> old 90s bug!)
      ),
    )

    // 2. GlobalFeed normal text vs QChat catch-up 10 minutes later
    assertTrue(
      deduper.shouldNotifyRoomMessage(
        serverId = "1001",
        isSmallRoom = true,
        isOwner = true,
        senderId = "u1",
        msgKind = "",
        snippet = "因为它是萌了，我放生了自己的素颜",
        msgTimeMs = t0 + 60_000L,
        source = "globalfeed",
        isCatchUp = false,
        nowMs = t0 + 60_000L,
      ),
    )
    assertFalse(
      deduper.shouldNotifyRoomMessage(
        serverId = "1001",
        isSmallRoom = true,
        isOwner = true,
        senderId = "u1",
        msgKind = "text",
        snippet = "因为它是萌了，我放生了自己的素颜",
        msgTimeMs = t0 + 62_000L,
        source = "qchat",
        isCatchUp = true,
        nowMs = t0 + 10L * 60_000L,
      ),
    )
  }

  @Test
  fun liveMessagesDedupeAcrossGlobalFeedAndQChatWithinTenMinutes() {
    val deduper = PushNotificationDeduplicator()
    val t0 = 1_700_000_000_000L

    // GlobalFeed [直播消息] (msgType=0) -> first live room card allowed when liveNotifyEnabled=false
    assertTrue(
      deduper.shouldNotifyRoomMessage(
        serverId = "2002",
        isSmallRoom = false,
        isOwner = true,
        senderId = "u2",
        msgKind = "",
        snippet = "[直播消息]",
        msgTimeMs = t0,
        source = "globalfeed",
        isCatchUp = false,
        nowMs = t0,
      ),
    )
    // QChat LIVEPUSH "[开播提醒] 今天聊聊" -> MUST be deduped!
    assertFalse(
      deduper.shouldNotifyRoomMessage(
        serverId = "2002",
        isSmallRoom = false,
        isOwner = true,
        senderId = "u2",
        msgKind = "live",
        snippet = "[开播提醒] 今天聊聊",
        msgTimeMs = t0 + 3_000L,
        source = "qchat",
        isCatchUp = false,
        nowMs = t0 + 3_000L,
      ),
    )
    // GlobalFeed [直播通知] 2 minutes later -> still deduped!
    assertFalse(
      deduper.shouldNotifyRoomMessage(
        serverId = "2002",
        isSmallRoom = false,
        isOwner = true,
        senderId = "u2",
        msgKind = "live",
        snippet = "[直播通知]",
        msgTimeMs = t0 + 120_000L,
        source = "globalfeed",
        isCatchUp = true,
        nowMs = t0 + 120_000L,
      ),
    )
  }

  @Test
  fun distinctLiveMessagesFromSameSourceStillNotify() {
    val deduper = PushNotificationDeduplicator()
    val t0 = 1_700_000_000_000L

    assertTrue(
      deduper.shouldNotifyRoomMessage(
        serverId = "3003",
        isSmallRoom = false,
        isOwner = true,
        senderId = "u3",
        msgKind = "text",
        snippet = "早安",
        msgTimeMs = t0,
        source = "globalfeed",
        isCatchUp = false,
        nowMs = t0,
      ),
    )
    // Different text 1s later -> allowed
    assertTrue(
      deduper.shouldNotifyRoomMessage(
        serverId = "3003",
        isSmallRoom = false,
        isOwner = true,
        senderId = "u3",
        msgKind = "text",
        snippet = "今天吃什么",
        msgTimeMs = t0 + 1_000L,
        source = "globalfeed",
        isCatchUp = false,
        nowMs = t0 + 1_000L,
      ),
    )
    // Same text 10s later on same live stream -> allowed (genuinely new message)
    assertTrue(
      deduper.shouldNotifyRoomMessage(
        serverId = "3003",
        isSmallRoom = false,
        isOwner = true,
        senderId = "u3",
        msgKind = "text",
        snippet = "早安",
        msgTimeMs = t0 + 10_000L,
        source = "globalfeed",
        isCatchUp = false,
        nowMs = t0 + 10_000L,
      ),
    )
    // Same text 1s later on same source -> suppressed echo
    assertFalse(
      deduper.shouldNotifyRoomMessage(
        serverId = "3003",
        isSmallRoom = false,
        isOwner = true,
        senderId = "u3",
        msgKind = "text",
        snippet = "早安",
        msgTimeMs = t0 + 11_000L,
        source = "globalfeed",
        isCatchUp = false,
        nowMs = t0 + 11_000L,
      ),
    )
  }

  @Test
  fun livePollerCoverageSuppressesRedundantRoomLiveCards() {
    val room = WatchedRoom(
      serverId = "5005",
      channelId = "c5",
      memberId = "m5",
      ownerId = "u5",
      ownerAccId = "acc5",
      memberName = "鲍雨欣",
    )
    assertFalse(
      PushNotificationDeduplicator.isLiveCoveredByLivePoller(
        PushConfig(liveNotifyEnabled = false, liveNotifyScope = "all"),
        room,
      ),
    )
    assertTrue(
      PushNotificationDeduplicator.isLiveCoveredByLivePoller(
        PushConfig(liveNotifyEnabled = true, liveNotifyScope = "all"),
        room,
      ),
    )
    assertTrue(
      PushNotificationDeduplicator.isLiveCoveredByLivePoller(
        PushConfig(liveNotifyEnabled = true, liveNotifyScope = "watched"),
        room,
      ),
    )
    assertTrue(
      PushNotificationDeduplicator.isLiveCoveredByLivePoller(
        PushConfig(
          liveNotifyEnabled = true,
          liveNotifyScope = "followed",
          followedUserIds = listOf("u5"),
        ),
        room,
      ),
    )
    assertFalse(
      PushNotificationDeduplicator.isLiveCoveredByLivePoller(
        PushConfig(
          liveNotifyEnabled = true,
          liveNotifyScope = "followed",
          followedUserIds = listOf("other"),
        ),
        room,
      ),
    )
  }
}
