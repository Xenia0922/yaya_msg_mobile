package com.yk1z.yayamsg.push

import org.junit.Assert.assertEquals
import org.junit.Test

class PushOemHelperTest {

  @Test
  fun resolveBrandKeyHandlesXiaomiFamily() {
    assertEquals("xiaomi", PushOemHelper.resolveBrandKey("Xiaomi", "Xiaomi"))
    assertEquals("xiaomi", PushOemHelper.resolveBrandKey("Xiaomi", "Redmi"))
    assertEquals("xiaomi", PushOemHelper.resolveBrandKey("XIAOMI", "POCO"))
    assertEquals("xiaomi", PushOemHelper.resolveBrandKey("redmi", null))
    assertEquals("xiaomi", PushOemHelper.resolveBrandKey(null, "poco"))
  }

  @Test
  fun resolveBrandKeyHandlesColorOsAndVivoFamilies() {
    assertEquals("coloros", PushOemHelper.resolveBrandKey("OPPO", "OPPO"))
    assertEquals("coloros", PushOemHelper.resolveBrandKey("OnePlus", "OnePlus"))
    assertEquals("coloros", PushOemHelper.resolveBrandKey("realme", "realme"))

    assertEquals("vivo", PushOemHelper.resolveBrandKey("vivo", "vivo"))
    assertEquals("vivo", PushOemHelper.resolveBrandKey("vivo", "iQOO"))
    assertEquals("vivo", PushOemHelper.resolveBrandKey("IQOO", null))
  }

  @Test
  fun resolveBrandKeyChecksHonorBeforeHuawei() {
    assertEquals("honor", PushOemHelper.resolveBrandKey("HONOR", "HONOR"))
    assertEquals("honor", PushOemHelper.resolveBrandKey("HUAWEI", "HONOR"))
    assertEquals("honor", PushOemHelper.resolveBrandKey(null, "honor"))
    assertEquals("huawei", PushOemHelper.resolveBrandKey("HUAWEI", "HUAWEI"))
    assertEquals("huawei", PushOemHelper.resolveBrandKey("huawei", null))
  }

  @Test
  fun resolveBrandKeyHandlesSamsungMeizuAndGeneric() {
    assertEquals("samsung", PushOemHelper.resolveBrandKey("samsung", "samsung"))
    assertEquals("meizu", PushOemHelper.resolveBrandKey("Meizu", "meizu"))

    assertEquals("generic", PushOemHelper.resolveBrandKey("Google", "Pixel"))
    assertEquals("generic", PushOemHelper.resolveBrandKey("", ""))
    assertEquals("generic", PushOemHelper.resolveBrandKey(null, null))
  }

  @Test
  fun realtimeHeartbeatIntervalIsThreeMinutes() {
    assertEquals(180_000L, PushKeepAliveScheduler.REALTIME_HEARTBEAT_INTERVAL_MS)
  }
}
