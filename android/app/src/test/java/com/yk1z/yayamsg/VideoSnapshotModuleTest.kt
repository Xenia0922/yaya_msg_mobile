package com.yk1z.yayamsg

import org.junit.Assert.assertEquals
import org.junit.Test

class VideoSnapshotModuleTest {

  @Test
  fun usesNativeVisualDimensionsWhenAspectMatchesSurfaceView() {
    // Portrait 720x1280 stream displayed on 1080x1920 SurfaceView -> keep native 720x1280
    assertEquals(
      720 to 1280,
      VideoSnapshotModule.resolveSurfaceCaptureDimensions(
        videoWidth = 720,
        videoHeight = 1280,
        unappliedRotation = 0,
        pixelWidthHeightRatio = 1f,
        viewWidth = 1080,
        viewHeight = 1920,
      ),
    )

    // 1920x1080 rotated 90deg -> visual 1080x1920 matches portrait SurfaceView
    assertEquals(
      1080 to 1920,
      VideoSnapshotModule.resolveSurfaceCaptureDimensions(
        videoWidth = 1920,
        videoHeight = 1080,
        unappliedRotation = 90,
        pixelWidthHeightRatio = 1f,
        viewWidth = 540,
        viewHeight = 960,
      ),
    )
  }

  @Test
  fun fallsBackToSurfaceViewSizeWhenVideoMetadataMissingOrMismatched() {
    assertEquals(
      1080 to 1920,
      VideoSnapshotModule.resolveSurfaceCaptureDimensions(
        videoWidth = 0,
        videoHeight = 0,
        unappliedRotation = 0,
        pixelWidthHeightRatio = 1f,
        viewWidth = 1080,
        viewHeight = 1920,
      ),
    )

    // Landscape metadata vs portrait SurfaceView -> avoid stretching
    assertEquals(
      540 to 960,
      VideoSnapshotModule.resolveSurfaceCaptureDimensions(
        videoWidth = 1920,
        videoHeight = 1080,
        unappliedRotation = 0,
        pixelWidthHeightRatio = 1f,
        viewWidth = 540,
        viewHeight = 960,
      ),
    )
  }

  @Test
  fun clampsOversizedDimensionsToMaxEdge() {
    assertEquals(1215 to 2160, VideoSnapshotModule.clampDimensions(2160, 3840, 2160))
    assertEquals(1080 to 1920, VideoSnapshotModule.clampDimensions(1080, 1920, 2160))
  }
}
