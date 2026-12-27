#import "YayaZipExtractor.h"
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

static uint16_t yaya_read_u16(const uint8_t *p) {
  return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static uint32_t yaya_read_u32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static uint64_t yaya_read_u64(const uint8_t *p) {
  return (uint64_t)yaya_read_u32(p) | ((uint64_t)yaya_read_u32(p + 4) << 32);
}

static NSError *yaya_zip_error(NSInteger code, NSString *msg) {
  return [NSError errorWithDomain:@"YayaZipExtractor"
                             code:code
                         userInfo:@{NSLocalizedDescriptionKey: msg ?: @"压缩包解压失败"}];
}

static BOOL yaya_copy_store(
    FILE *inFp,
    FILE *outFp,
    uint64_t compressedSize,
    BOOL (^ _Nullable shouldCancel)(void),
    NSError **error) {
  uint8_t buf[65536];
  uint64_t remaining = compressedSize;
  while (remaining > 0) {
    if (shouldCancel && shouldCancel()) {
      if (error) *error = yaya_zip_error(-99, @"已取消下载");
      return NO;
    }
    size_t want = remaining > sizeof(buf) ? sizeof(buf) : (size_t)remaining;
    size_t got = fread(buf, 1, want, inFp);
    if (got == 0) {
      if (error) *error = yaya_zip_error(-10, @"压缩包内容提前结束");
      return NO;
    }
    if (fwrite(buf, 1, got, outFp) != got) {
      if (error) *error = yaya_zip_error(-11, @"写入解压文件失败，请检查存储空间");
      return NO;
    }
    remaining -= got;
  }
  return YES;
}

static BOOL yaya_copy_deflate(
    FILE *inFp,
    FILE *outFp,
    uint64_t compressedSize,
    BOOL (^ _Nullable shouldCancel)(void),
    NSError **error) {
  z_stream zs;
  memset(&zs, 0, sizeof(zs));
  if (inflateInit2(&zs, -MAX_WBITS) != Z_OK) {
    if (error) *error = yaya_zip_error(-12, @"zlib 初始化失败");
    return NO;
  }

  uint8_t inBuf[65536];
  uint8_t outBuf[65536];
  uint64_t remaining = compressedSize;
  int ret = Z_OK;
  BOOL ok = YES;

  while (ret != Z_STREAM_END) {
    if (shouldCancel && shouldCancel()) {
      ok = NO;
      if (error) *error = yaya_zip_error(-99, @"已取消下载");
      break;
    }
    if (zs.avail_in == 0) {
      if (remaining == 0) {
        ok = NO;
        if (error) *error = yaya_zip_error(-13, @"压缩流数据不完整");
        break;
      }
      size_t want = remaining > sizeof(inBuf) ? sizeof(inBuf) : (size_t)remaining;
      size_t got = fread(inBuf, 1, want, inFp);
      if (got == 0) {
        ok = NO;
        if (error) *error = yaya_zip_error(-13, @"压缩包读取中断");
        break;
      }
      remaining -= got;
      zs.next_in = inBuf;
      zs.avail_in = (uInt)got;
    }

    zs.next_out = outBuf;
    zs.avail_out = (uInt)sizeof(outBuf);
    ret = inflate(&zs, Z_NO_FLUSH);
    if (ret != Z_OK && ret != Z_STREAM_END) {
      ok = NO;
      if (error) *error = yaya_zip_error(-14, [NSString stringWithFormat:@"压缩数据损坏 (zlib %d)", ret]);
      break;
    }
    size_t produced = sizeof(outBuf) - zs.avail_out;
    if (produced > 0) {
      if (fwrite(outBuf, 1, produced, outFp) != produced) {
        ok = NO;
        if (error) *error = yaya_zip_error(-11, @"写入解压文件失败，请检查存储空间");
        break;
      }
    }
  }

  inflateEnd(&zs);
  return ok;
}

@implementation YayaZipExtractor

+ (nullable NSNumber *)extractZipAtPath:(NSString *)zipPath
                            toDirectory:(NSString *)destDir
                           shouldCancel:(nullable BOOL (^)(void))shouldCancel
                                  error:(NSError * _Nullable * _Nullable)error {
  NSFileManager *fm = [NSFileManager defaultManager];
  if (![fm createDirectoryAtPath:destDir withIntermediateDirectories:YES attributes:nil error:error]) {
    return nil;
  }

  NSString *canonicalDest = [[NSURL fileURLWithPath:destDir] URLByResolvingSymlinksInPath].path;
  if (canonicalDest.length == 0) {
    canonicalDest = destDir;
  }
  NSString *canonicalPrefix = [canonicalDest hasSuffix:@"/"] ? canonicalDest : [canonicalDest stringByAppendingString:@"/"];

  FILE *fp = fopen(zipPath.fileSystemRepresentation, "rb");
  if (!fp) {
    if (error) *error = yaya_zip_error(-1, @"无法打开模型压缩包");
    return nil;
  }

  if (fseeko(fp, 0, SEEK_END) != 0) {
    fclose(fp);
    if (error) *error = yaya_zip_error(-2, @"读取压缩包大小失败");
    return nil;
  }
  off_t fileSize = ftello(fp);
  if (fileSize < 22) {
    fclose(fp);
    if (error) *error = yaya_zip_error(-3, @"压缩包文件不完整");
    return nil;
  }

  // Locate End of Central Directory (EOCD) within the trailing 64KB + 22 bytes.
  off_t maxSearch = fileSize < 65557 ? fileSize : 65557;
  off_t searchStart = fileSize - maxSearch;
  uint8_t *tailBuf = (uint8_t *)malloc((size_t)maxSearch);
  if (!tailBuf) {
    fclose(fp);
    if (error) *error = yaya_zip_error(-4, @"内存不足");
    return nil;
  }
  if (fseeko(fp, searchStart, SEEK_SET) != 0 || fread(tailBuf, 1, (size_t)maxSearch, fp) != (size_t)maxSearch) {
    free(tailBuf);
    fclose(fp);
    if (error) *error = yaya_zip_error(-5, @"读取压缩包尾部失败");
    return nil;
  }

  off_t eocdOffset = -1;
  uint64_t totalEntries = 0;
  uint64_t cdSize = 0;
  uint64_t cdOffset = 0;

  for (off_t pos = maxSearch - 22; pos >= 0; pos--) {
    if (yaya_read_u32(tailBuf + pos) == 0x06054b50U) {
      uint16_t commentLen = yaya_read_u16(tailBuf + pos + 20);
      if (pos + 22 + (off_t)commentLen == maxSearch) {
        eocdOffset = searchStart + pos;
        totalEntries = yaya_read_u16(tailBuf + pos + 10);
        cdSize = yaya_read_u32(tailBuf + pos + 12);
        cdOffset = yaya_read_u32(tailBuf + pos + 16);
        break;
      }
    }
  }
  free(tailBuf);

  if (eocdOffset < 0) {
    fclose(fp);
    if (error) *error = yaya_zip_error(-6, @"无效的 ZIP 压缩包（未找到目录尾）");
    return nil;
  }

  // Handle ZIP64 EOCD if present.
  if ((totalEntries == 0xFFFFU || cdSize == 0xFFFFFFFFU || cdOffset == 0xFFFFFFFFU) && eocdOffset >= 20) {
    uint8_t loc[20];
    if (fseeko(fp, eocdOffset - 20, SEEK_SET) == 0 && fread(loc, 1, 20, fp) == 20 &&
        yaya_read_u32(loc) == 0x07064b50U) {
      uint64_t zip64EocdOffset = yaya_read_u64(loc + 8);
      uint8_t z64[56];
      if (fseeko(fp, (off_t)zip64EocdOffset, SEEK_SET) == 0 && fread(z64, 1, 56, fp) == 56 &&
          yaya_read_u32(z64) == 0x06064b50U) {
        totalEntries = yaya_read_u64(z64 + 32);
        cdSize = yaya_read_u64(z64 + 40);
        cdOffset = yaya_read_u64(z64 + 48);
      }
    }
  }

  if (cdOffset > (uint64_t)fileSize || fseeko(fp, (off_t)cdOffset, SEEK_SET) != 0) {
    fclose(fp);
    if (error) *error = yaya_zip_error(-7, @"无效的 ZIP 中央目录偏移");
    return nil;
  }

  NSInteger extractedCount = 0;
  for (uint64_t idx = 0; idx < totalEntries; idx++) {
    if (shouldCancel && shouldCancel()) {
      fclose(fp);
      if (error) *error = yaya_zip_error(-99, @"已取消下载");
      return nil;
    }

    uint8_t cdHdr[46];
    if (fread(cdHdr, 1, 46, fp) != 46 || yaya_read_u32(cdHdr) != 0x02014b50U) {
      fclose(fp);
      if (error) *error = yaya_zip_error(-8, @"ZIP 中央目录损坏");
      return nil;
    }

    uint16_t method = yaya_read_u16(cdHdr + 10);
    uint64_t compSize = yaya_read_u32(cdHdr + 20);
    uint64_t uncompSize = yaya_read_u32(cdHdr + 24);
    uint16_t nameLen = yaya_read_u16(cdHdr + 28);
    uint16_t extraLen = yaya_read_u16(cdHdr + 30);
    uint16_t commentLen = yaya_read_u16(cdHdr + 32);
    uint64_t localOffset = yaya_read_u32(cdHdr + 42);

    char *nameBuf = (char *)malloc((size_t)nameLen + 1);
    uint8_t *extraBuf = extraLen > 0 ? (uint8_t *)malloc((size_t)extraLen) : NULL;
    if (!nameBuf || (extraLen > 0 && !extraBuf)) {
      free(nameBuf);
      free(extraBuf);
      fclose(fp);
      if (error) *error = yaya_zip_error(-4, @"内存不足");
      return nil;
    }

    if ((nameLen > 0 && fread(nameBuf, 1, nameLen, fp) != nameLen) ||
        (extraLen > 0 && fread(extraBuf, 1, extraLen, fp) != extraLen) ||
        (commentLen > 0 && fseeko(fp, commentLen, SEEK_CUR) != 0)) {
      free(nameBuf);
      free(extraBuf);
      fclose(fp);
      if (error) *error = yaya_zip_error(-8, @"读取 ZIP 条目元数据失败");
      return nil;
    }
    nameBuf[nameLen] = '\0';

    // Parse ZIP64 extra field (header ID 0x0001) if needed.
    if (extraBuf && (uncompSize == 0xFFFFFFFFU || compSize == 0xFFFFFFFFU || localOffset == 0xFFFFFFFFU)) {
      size_t epos = 0;
      while (epos + 4 <= extraLen) {
        uint16_t eid = yaya_read_u16(extraBuf + epos);
        uint16_t esz = yaya_read_u16(extraBuf + epos + 2);
        epos += 4;
        if (epos + esz > extraLen) break;
        if (eid == 0x0001) {
          size_t zpos = epos;
          if (uncompSize == 0xFFFFFFFFU && zpos + 8 <= epos + esz) {
            uncompSize = yaya_read_u64(extraBuf + zpos);
            zpos += 8;
          }
          if (compSize == 0xFFFFFFFFU && zpos + 8 <= epos + esz) {
            compSize = yaya_read_u64(extraBuf + zpos);
            zpos += 8;
          }
          if (localOffset == 0xFFFFFFFFU && zpos + 8 <= epos + esz) {
            localOffset = yaya_read_u64(extraBuf + zpos);
            zpos += 8;
          }
          break;
        }
        epos += esz;
      }
    }

    NSString *rawName = [[NSString alloc] initWithBytes:nameBuf length:nameLen encoding:NSUTF8StringEncoding];
    if (!rawName) {
      rawName = [[NSString alloc] initWithBytes:nameBuf length:nameLen encoding:NSISOLatin1StringEncoding];
    }
    free(nameBuf);
    free(extraBuf);
    (void)uncompSize;

    if (!rawName || rawName.length == 0 || [rawName hasSuffix:@"/"] || [rawName hasSuffix:@"\\"]) {
      continue;
    }

    NSString *normalized = [rawName stringByReplacingOccurrencesOfString:@"\\" withString:@"/"];
    while ([normalized hasPrefix:@"/"]) {
      normalized = [normalized substringFromIndex:1];
    }
    NSArray<NSString *> *rawSegments = [normalized componentsSeparatedByString:@"/"];
    NSMutableArray<NSString *> *segments = [NSMutableArray arrayWithCapacity:rawSegments.count];
    for (NSString *seg in rawSegments) {
      if (seg.length == 0) continue;
      if ([seg isEqualToString:@".."] || [seg isEqualToString:@"."] || [seg containsString:@":"]) {
        fclose(fp);
        if (error) *error = yaya_zip_error(-20, [NSString stringWithFormat:@"压缩包路径异常: %@", rawName]);
        return nil;
      }
      [segments addObject:seg];
    }
    if (segments.count == 0) continue;
    if ([segments.firstObject isEqualToString:@"__MACOSX"] || [segments.lastObject isEqualToString:@".DS_Store"]) {
      continue;
    }

    NSString *relPath = [segments componentsJoinedByString:@"/"];
    NSString *outPath = [canonicalDest stringByAppendingPathComponent:relPath];
    NSString *parentDir = [outPath stringByDeletingLastPathComponent];
    if (![fm createDirectoryAtPath:parentDir withIntermediateDirectories:YES attributes:nil error:error]) {
      fclose(fp);
      return nil;
    }
    NSString *resolvedParent = [[NSURL fileURLWithPath:parentDir] URLByResolvingSymlinksInPath].path ?: parentDir;
    NSString *resolvedOut = [resolvedParent stringByAppendingPathComponent:[outPath lastPathComponent]];
    if (![resolvedOut hasPrefix:canonicalPrefix]) {
      fclose(fp);
      if (error) *error = yaya_zip_error(-21, [NSString stringWithFormat:@"压缩包路径越界: %@", rawName]);
      return nil;
    }

    if (method != 0 && method != 8) {
      fclose(fp);
      if (error) *error = yaya_zip_error(-22, [NSString stringWithFormat:@"不支持的压缩算法 (%u)", method]);
      return nil;
    }

    off_t nextCdPos = ftello(fp);
    uint8_t localHdr[30];
    if (fseeko(fp, (off_t)localOffset, SEEK_SET) != 0 ||
        fread(localHdr, 1, 30, fp) != 30 ||
        yaya_read_u32(localHdr) != 0x04034b50U) {
      fclose(fp);
      if (error) *error = yaya_zip_error(-9, @"ZIP 本地文件头损坏");
      return nil;
    }
    uint16_t localNameLen = yaya_read_u16(localHdr + 26);
    uint16_t localExtraLen = yaya_read_u16(localHdr + 28);
    if (fseeko(fp, (off_t)localNameLen + (off_t)localExtraLen, SEEK_CUR) != 0) {
      fclose(fp);
      if (error) *error = yaya_zip_error(-9, @"定位压缩数据失败");
      return nil;
    }

    FILE *outFp = fopen(resolvedOut.fileSystemRepresentation, "wb");
    if (!outFp) {
      fclose(fp);
      if (error) *error = yaya_zip_error(-11, [NSString stringWithFormat:@"无法创建解压文件: %@", relPath]);
      return nil;
    }

    BOOL entryOk = NO;
    if (method == 0) {
      entryOk = yaya_copy_store(fp, outFp, compSize, shouldCancel, error);
    } else {
      entryOk = yaya_copy_deflate(fp, outFp, compSize, shouldCancel, error);
    }
    fclose(outFp);

    if (!entryOk) {
      [fm removeItemAtPath:resolvedOut error:nil];
      fclose(fp);
      return nil;
    }

    extractedCount += 1;
    if (fseeko(fp, nextCdPos, SEEK_SET) != 0) {
      fclose(fp);
      if (error) *error = yaya_zip_error(-9, @"恢复中央目录读取位置失败");
      return nil;
    }
  }

  fclose(fp);
  if (extractedCount <= 0) {
    if (error) *error = yaya_zip_error(-23, @"压缩包内容为空");
    return nil;
  }
  return @(extractedCount);
}

@end
