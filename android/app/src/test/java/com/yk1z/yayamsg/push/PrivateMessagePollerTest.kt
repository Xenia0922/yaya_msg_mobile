package com.yk1z.yayamsg.push

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PrivateMessagePollerTest {

  @Test
  fun suppressesOutgoingFlipBumpingLastTimeWhenUnreadCountUnchanged() {
    val now = 1_767_200_000_000L
    val baseline = now - 3_600_000L
    val prevSeen = now - 600_000L

    // Conversation already has 1 unread old birthday wish; user sends flip card -> lastTime jumps to now, unread stays 1
    assertFalse(
      PrivateMessagePoller.shouldNotifyPmUpdate(
        baselineReady = true,
        prevSeenMs = prevSeen,
        prevUnreadCount = 1,
        msgTimeMs = now,
        unreadCount = 1,
        nowMs = now,
        baselineSeededAtMs = baseline,
        isSelfOrOutgoing = false,
      ),
    )

    // Genuine new message from member increments unread 1 -> 2 -> MUST notify
    assertTrue(
      PrivateMessagePoller.shouldNotifyPmUpdate(
        baselineReady = true,
        prevSeenMs = prevSeen,
        prevUnreadCount = 1,
        msgTimeMs = now,
        unreadCount = 2,
        nowMs = now,
        baselineSeededAtMs = baseline,
        isSelfOrOutgoing = false,
      ),
    )

    // Conversation previously read (prevUnread = 0) gets a new message (unread = 1) -> MUST notify
    assertTrue(
      PrivateMessagePoller.shouldNotifyPmUpdate(
        baselineReady = true,
        prevSeenMs = prevSeen,
        prevUnreadCount = 0,
        msgTimeMs = now,
        unreadCount = 1,
        nowMs = now,
        baselineSeededAtMs = baseline,
        isSelfOrOutgoing = false,
      ),
    )

    // Self-sent message or unanswered flipcard -> MUST suppress even if prevUnread == 0
    assertFalse(
      PrivateMessagePoller.shouldNotifyPmUpdate(
        baselineReady = true,
        prevSeenMs = prevSeen,
        prevUnreadCount = 0,
        msgTimeMs = now,
        unreadCount = 1,
        nowMs = now,
        baselineSeededAtMs = baseline,
        isSelfOrOutgoing = true,
      ),
    )
  }

  @Test
  fun detectsSelfSenderAndUnansweredFlipcardQuestion() {
    assertTrue(
      PrivateMessagePoller.isSelfOrOutgoingFields(
        senderCandidates = arrayOf("888888"),
        newestTypeRaw = "TEXT",
        newestQuestion = "",
        newestAnswer = "",
        newestAnswerContent = "",
        selfUserId = "888888",
        selfAccountId = "acc_self",
      ),
    )
    assertFalse(
      PrivateMessagePoller.isSelfOrOutgoingFields(
        senderCandidates = arrayOf("63560"),
        newestTypeRaw = "TEXT",
        newestQuestion = "",
        newestAnswer = "",
        newestAnswerContent = "",
        selfUserId = "888888",
        selfAccountId = "acc_self",
      ),
    )
    assertTrue(
      PrivateMessagePoller.isSelfOrOutgoingFields(
        senderCandidates = emptyArray(),
        newestTypeRaw = "FLIPCARD",
        newestQuestion = "新年快乐呀",
        newestAnswer = "",
        newestAnswerContent = "",
        selfUserId = "888888",
        selfAccountId = "acc_self",
      ),
    )
    assertFalse(
      PrivateMessagePoller.isSelfOrOutgoingFields(
        senderCandidates = emptyArray(),
        newestTypeRaw = "FLIPCARD",
        newestQuestion = "新年快乐呀",
        newestAnswer = "你也新年快乐！",
        newestAnswerContent = "",
        selfUserId = "888888",
        selfAccountId = "acc_self",
      ),
    )
    // New-format member FLIPCARD_ANSWER (text or video stored outside answer/answerContent) must NOT be suppressed
    assertFalse(
      PrivateMessagePoller.isSelfOrOutgoingFields(
        senderCandidates = emptyArray(),
        newestTypeRaw = "FLIPCARD_ANSWER",
        newestQuestion = "新年快乐呀",
        newestAnswer = "",
        newestAnswerContent = "",
        selfUserId = "888888",
        selfAccountId = "acc_self",
      ),
    )
    assertFalse(
      PrivateMessagePoller.isSelfOrOutgoingFields(
        senderCandidates = emptyArray(),
        newestTypeRaw = "FLIPCARD",
        newestQuestion = "新年快乐呀",
        newestAnswer = "",
        newestAnswerContent = "",
        selfUserId = "888888",
        selfAccountId = "acc_self",
        hasReplyPayload = true,
      ),
    )
  }
}
