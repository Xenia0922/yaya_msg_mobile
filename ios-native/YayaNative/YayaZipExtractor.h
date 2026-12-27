#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface YayaZipExtractor : NSObject

/// Streams and extracts a ZIP archive (STORE / DEFLATE, ZIP32 / ZIP64) to `destDir`
/// with path-traversal protection and low peak memory (< 1 MB even for 800 MB archives).
/// Returns extracted regular file count (> 0 on success), or nil with error on failure/cancellation.
+ (nullable NSNumber *)extractZipAtPath:(NSString *)zipPath
                            toDirectory:(NSString *)destDir
                           shouldCancel:(nullable BOOL (^)(void))shouldCancel
                                  error:(NSError * _Nullable * _Nullable)error;

@end

NS_ASSUME_NONNULL_END
