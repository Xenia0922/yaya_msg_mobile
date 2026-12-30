#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Thin Objective-C wrapper around SherpaOnnxC.xcframework C API.
/// Keeps C struct layout and pointer lifetime isolated from Swift bridging.
@interface YayaSherpaOnnxRunner : NSObject

+ (BOOL)isRuntimeLinked;
+ (uint64_t)availableMemoryBytes;

/// Currently loaded ASR model identifier (empty string if none).
@property (nonatomic, readonly, copy) NSString *loadedModelId;

/// Release all cached recognizers and punctuation models immediately.
- (void)releaseAll;

/// Load or reuse an ASR recognizer for the given model directory.
/// Supported engineType values: "qwen3-asr", "funasr-nano", "firered-ctc", "sensevoice", "zipformer-ctc".
- (BOOL)ensureRecognizerForModelId:(NSString *)modelId
                        engineType:(NSString *)engineType
                          modelDir:(NSString *)modelDir
                      convFrontend:(nullable NSString *)convFrontend
                           encoder:(nullable NSString *)encoder
                           decoder:(nullable NSString *)decoder
                    encoderAdaptor:(nullable NSString *)encoderAdaptor
                               llm:(nullable NSString *)llm
                         embedding:(nullable NSString *)embedding
                         tokenizer:(nullable NSString *)tokenizer
                         modelFile:(nullable NSString *)modelFile
                        tokensFile:(nullable NSString *)tokensFile
                          hotwords:(NSString *)hotwords
                          language:(NSString *)language
                        numThreads:(NSInteger)numThreads
                             error:(NSError * _Nullable * _Nullable)error;

/// Decode one chunk of 16kHz mono float32 PCM samples using the loaded recognizer.
- (nullable NSString *)decodeChunk:(const float *)samples
                             count:(NSInteger)count
                        sampleRate:(NSInteger)sampleRate
                             error:(NSError * _Nullable * _Nullable)error;

/// Load or reuse CT-Transformer offline punctuation model and restore punctuation on `text`.
- (nullable NSString *)addPunctuation:(NSString *)text
                       modelFilePath:(NSString *)modelFilePath
                               mtime:(double)mtime
                          numThreads:(NSInteger)numThreads;

/// Run TEN-VAD or Silero VAD over 16kHz float32 PCM samples.
/// Returns an array of dictionaries @{ @"start": @(int64_t), @"length": @(int32_t) }, or nil on unavailable/failure.
- (nullable NSArray<NSDictionary<NSString *, NSNumber *> *> *)detectSpeechSegments:(const float *)samples
                                                                             count:(NSInteger)count
                                                                        sampleRate:(NSInteger)sampleRate
                                                                      vadModelPath:(NSString *)vadModelPath
                                                                           vadType:(NSString *)vadType
                                                                             mtime:(double)mtime
                                                                      maxSpeechSec:(float)maxSpeechSec;

@end

NS_ASSUME_NONNULL_END
