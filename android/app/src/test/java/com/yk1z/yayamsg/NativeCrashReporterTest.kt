package com.yk1z.yayamsg

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class NativeCrashReporterTest {

  @Test
  fun classifiesCrashAndAbnormalExitReasons() {
    val javaCrash = NativeCrashReporter.classifyExitReason(4)
    assertNotNull(javaCrash)
    assertEquals("crash", javaCrash!!.level)

    val nativeCrash = NativeCrashReporter.classifyExitReason(5)
    assertNotNull(nativeCrash)
    assertEquals("crash", nativeCrash!!.level)

    val anr = NativeCrashReporter.classifyExitReason(6)
    assertNotNull(anr)
    assertEquals("crash", anr!!.level)

    val lmk = NativeCrashReporter.classifyExitReason(3)
    assertNotNull(lmk)
    assertEquals("crash", lmk!!.level)

    val excessive = NativeCrashReporter.classifyExitReason(9)
    assertNotNull(excessive)
    assertEquals("crash", excessive!!.level)

    val freezer = NativeCrashReporter.classifyExitReason(14)
    assertNotNull(freezer)
    assertEquals("warn", freezer!!.level)
  }

  @Test
  fun ignoresNormalAndUserInitiatedExits() {
    assertNull(NativeCrashReporter.classifyExitReason(1)) // REASON_EXIT_SELF
    assertNull(NativeCrashReporter.classifyExitReason(10)) // REASON_USER_REQUESTED
    assertNull(NativeCrashReporter.classifyExitReason(11)) // REASON_USER_STOPPED
    assertNull(NativeCrashReporter.classifyExitReason(12)) // REASON_PACKAGE_STATE_CHANGE
    assertNull(NativeCrashReporter.classifyExitReason(13)) // REASON_PACKAGE_UPDATED
  }

  @Test
  fun formatsFatalSignalNames() {
    assertEquals("SIGSEGV(11)", NativeCrashReporter.formatSignalIfApplicable(5, 11))
    assertEquals("SIGABRT(6)", NativeCrashReporter.formatSignalIfApplicable(5, 6))
    assertEquals("SIGKILL(9)", NativeCrashReporter.formatSignalIfApplicable(2, 9))
    assertEquals("sig=31", NativeCrashReporter.formatSignalIfApplicable(5, 31))
    assertEquals("", NativeCrashReporter.formatSignalIfApplicable(4, 11))
    assertEquals("", NativeCrashReporter.formatSignalIfApplicable(5, 0))
  }
}
