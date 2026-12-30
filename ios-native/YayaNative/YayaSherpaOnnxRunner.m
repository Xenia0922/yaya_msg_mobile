#import "YayaSherpaOnnxRunner.h"
#include <math.h>
#include <os/proc.h>
#include <string.h>

#if __has_include(<SherpaOnnxC/sherpa-onnx/c-api/c-api.h>)
#define YAYA_HAS_SHERPA_ONNX 1
#import <SherpaOnnxC/sherpa-onnx/c-api/c-api.h>
#else
#define YAYA_HAS_SHERPA_ONNX 0
#endif

static NSError *yaya_sherpa_error(NSInteger code, NSString *msg) {
  return [NSError errorWithDomain:@"YayaSherpaOnnx"
                             code:code
                         userInfo:@{NSLocalizedDescriptionKey: msg ?: @"本地语音识别引擎异常"}];
}

@implementation YayaSherpaOnnxRunner {
  NSString *_loadedModelId;
  NSString *_loadedEngineType;
  NSString *_loadedHotwordsKey;
  NSString *_loadedLanguageKey;
  double _loadedPunctMtime;
  NSString *_loadedPunctPath;
  NSString *_loadedVadPath;
  NSString *_loadedVadType;
  double _loadedVadMtime;
  float _loadedVadMaxSec;
  int32_t _loadedVadSampleRate;
#if YAYA_HAS_SHERPA_ONNX
  const SherpaOnnxOfflineRecognizer *_offlineRecognizer;
  const SherpaOnnxOnlineRecognizer *_onlineRecognizer;
  const SherpaOnnxOfflinePunctuation *_offlinePunctuation;
  const SherpaOnnxVoiceActivityDetector *_vad;
#endif
}

+ (BOOL)isRuntimeLinked {
#if YAYA_HAS_SHERPA_ONNX
  return YES;
#else
  return NO;
#endif
}

+ (uint64_t)availableMemoryBytes {
  return (uint64_t)os_proc_available_memory();
}

- (instancetype)init {
  self = [super init];
  if (self) {
    _loadedModelId = @"";
    _loadedEngineType = @"";
    _loadedHotwordsKey = @"";
    _loadedLanguageKey = @"";
    _loadedPunctPath = @"";
    _loadedPunctMtime = 0.0;
    _loadedVadPath = @"";
    _loadedVadType = @"";
    _loadedVadMtime = 0.0;
    _loadedVadMaxSec = 0.0f;
    _loadedVadSampleRate = 0;
  }
  return self;
}

- (void)dealloc {
  [self releaseAll];
}

- (NSString *)loadedModelId {
  return _loadedModelId ?: @"";
}

- (void)releaseAll {
#if YAYA_HAS_SHERPA_ONNX
  if (_offlineRecognizer != NULL) {
    SherpaOnnxDestroyOfflineRecognizer(_offlineRecognizer);
    _offlineRecognizer = NULL;
  }
  if (_onlineRecognizer != NULL) {
    SherpaOnnxDestroyOnlineRecognizer(_onlineRecognizer);
    _onlineRecognizer = NULL;
  }
  if (_offlinePunctuation != NULL) {
    SherpaOnnxDestroyOfflinePunctuation(_offlinePunctuation);
    _offlinePunctuation = NULL;
  }
  if (_vad != NULL) {
    SherpaOnnxDestroyVoiceActivityDetector(_vad);
    _vad = NULL;
  }
#endif
  _loadedModelId = @"";
  _loadedEngineType = @"";
  _loadedHotwordsKey = @"";
  _loadedLanguageKey = @"";
  _loadedPunctPath = @"";
  _loadedPunctMtime = 0.0;
  _loadedVadPath = @"";
  _loadedVadType = @"";
  _loadedVadMtime = 0.0;
  _loadedVadMaxSec = 0.0f;
  _loadedVadSampleRate = 0;
}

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
                             error:(NSError * _Nullable * _Nullable)error {
#if !YAYA_HAS_SHERPA_ONNX
  if (error) *error = yaya_sherpa_error(-100, @"当前 iOS 安装包未内置离线语音推理引擎");
  return NO;
#else
  NSString *wantEngine = engineType ?: @"zipformer-ctc";
  BOOL usesHotwords = [wantEngine isEqualToString:@"qwen3-asr"] || [wantEngine isEqualToString:@"funasr-nano"];
  NSString *hwKey = usesHotwords ? (hotwords ?: @"") : @"";
  NSString *langKey = [wantEngine isEqualToString:@"sensevoice"]
      ? (language ?: @"auto")
      : ([wantEngine isEqualToString:@"funasr-nano"] ? (language ?: @"") : @"");
  int32_t threads = (int32_t)MAX(1, MIN(6, numThreads));

  BOOL sameLoaded =
      [_loadedModelId isEqualToString:modelId] &&
      [_loadedEngineType isEqualToString:wantEngine] &&
      [_loadedHotwordsKey isEqualToString:hwKey] &&
      [_loadedLanguageKey isEqualToString:langKey] &&
      (([wantEngine isEqualToString:@"zipformer-ctc"] && _onlineRecognizer != NULL) ||
       (![wantEngine isEqualToString:@"zipformer-ctc"] && _offlineRecognizer != NULL));

  if (sameLoaded) {
    return YES;
  }

  // Release only ASR recognizers; keep punctuation model if still valid.
  if (_offlineRecognizer != NULL) {
    SherpaOnnxDestroyOfflineRecognizer(_offlineRecognizer);
    _offlineRecognizer = NULL;
  }
  if (_onlineRecognizer != NULL) {
    SherpaOnnxDestroyOnlineRecognizer(_onlineRecognizer);
    _onlineRecognizer = NULL;
  }
  _loadedModelId = @"";
  _loadedEngineType = @"";
  _loadedHotwordsKey = @"";
  _loadedLanguageKey = @"";

  if ([wantEngine isEqualToString:@"zipformer-ctc"]) {
    if (modelFile.length == 0 || tokensFile.length == 0) {
      if (error) *error = yaya_sherpa_error(-2, @"缺少 Zipformer 模型文件或 tokens.txt");
      return NO;
    }
    SherpaOnnxOnlineRecognizerConfig cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.feat_config.sample_rate = 16000;
    cfg.feat_config.feature_dim = 80;
    cfg.model_config.zipformer2_ctc.model = modelFile.UTF8String;
    cfg.model_config.tokens = tokensFile.UTF8String;
    cfg.model_config.num_threads = threads;
    cfg.model_config.provider = "cpu";
    cfg.model_config.debug = 0;
    cfg.decoding_method = "greedy_search";
    cfg.enable_endpoint = 0;

    _onlineRecognizer = SherpaOnnxCreateOnlineRecognizer(&cfg);
    if (_onlineRecognizer == NULL) {
      if (error) *error = yaya_sherpa_error(-3, @"Zipformer 离线识别引擎初始化失败");
      return NO;
    }
  } else {
    SherpaOnnxOfflineRecognizerConfig cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.feat_config.sample_rate = 16000;
    cfg.feat_config.feature_dim = 80;
    cfg.model_config.num_threads = threads;
    cfg.model_config.provider = "cpu";
    cfg.model_config.debug = 0;
    cfg.decoding_method = "greedy_search";

    if ([wantEngine isEqualToString:@"qwen3-asr"]) {
      if (convFrontend.length == 0 || encoder.length == 0 || decoder.length == 0 || tokenizer.length == 0) {
        if (error) *error = yaya_sherpa_error(-2, @"缺少 Qwen3-ASR 必需模型文件");
        return NO;
      }
      cfg.model_config.qwen3_asr.conv_frontend = convFrontend.UTF8String;
      cfg.model_config.qwen3_asr.encoder = encoder.UTF8String;
      cfg.model_config.qwen3_asr.decoder = decoder.UTF8String;
      cfg.model_config.qwen3_asr.tokenizer = tokenizer.UTF8String;
      cfg.model_config.qwen3_asr.max_total_len = 1024;
      cfg.model_config.qwen3_asr.max_new_tokens = 256;
      cfg.model_config.qwen3_asr.temperature = 0.0f;
      cfg.model_config.qwen3_asr.top_p = 0.8f;
      cfg.model_config.qwen3_asr.seed = 42;
      cfg.model_config.qwen3_asr.hotwords = hwKey.UTF8String;
      cfg.model_config.tokens = "";
    } else if ([wantEngine isEqualToString:@"funasr-nano"]) {
      if (encoderAdaptor.length == 0 || llm.length == 0 || embedding.length == 0 || tokenizer.length == 0) {
        if (error) *error = yaya_sherpa_error(-2, @"缺少 FunASR-Nano 必需模型文件");
        return NO;
      }
      cfg.model_config.funasr_nano.encoder_adaptor = encoderAdaptor.UTF8String;
      cfg.model_config.funasr_nano.llm = llm.UTF8String;
      cfg.model_config.funasr_nano.embedding = embedding.UTF8String;
      cfg.model_config.funasr_nano.tokenizer = tokenizer.UTF8String;
      cfg.model_config.funasr_nano.system_prompt = "You are a helpful assistant.";
      cfg.model_config.funasr_nano.user_prompt = "语音转写：";
      cfg.model_config.funasr_nano.max_new_tokens = 256;
      cfg.model_config.funasr_nano.temperature = 1e-6f;
      cfg.model_config.funasr_nano.top_p = 0.8f;
      cfg.model_config.funasr_nano.seed = 42;
      cfg.model_config.funasr_nano.language = langKey.UTF8String;
      cfg.model_config.funasr_nano.itn = 1;
      cfg.model_config.funasr_nano.hotwords = hwKey.UTF8String;
      cfg.model_config.tokens = "";
    } else if ([wantEngine isEqualToString:@"firered-ctc"]) {
      if (modelFile.length == 0 || tokensFile.length == 0) {
        if (error) *error = yaya_sherpa_error(-2, @"缺少 FireRedASR2 模型文件或 tokens.txt");
        return NO;
      }
      cfg.model_config.fire_red_asr_ctc.model = modelFile.UTF8String;
      cfg.model_config.tokens = tokensFile.UTF8String;
    } else {
      // sensevoice
      if (modelFile.length == 0 || tokensFile.length == 0) {
        if (error) *error = yaya_sherpa_error(-2, @"缺少 SenseVoice 模型文件或 tokens.txt");
        return NO;
      }
      cfg.model_config.sense_voice.model = modelFile.UTF8String;
      cfg.model_config.sense_voice.language = langKey.UTF8String;
      cfg.model_config.sense_voice.use_itn = 1;
      cfg.model_config.tokens = tokensFile.UTF8String;
    }

    _offlineRecognizer = SherpaOnnxCreateOfflineRecognizer(&cfg);
    if (_offlineRecognizer == NULL) {
      if (error) *error = yaya_sherpa_error(-3, @"离线识别引擎初始化失败（可能内存不足或模型文件损坏）");
      return NO;
    }
  }

  _loadedModelId = [modelId copy];
  _loadedEngineType = [wantEngine copy];
  _loadedHotwordsKey = [hwKey copy];
  _loadedLanguageKey = [langKey copy];
  return YES;
#endif
}

- (nullable NSString *)decodeChunk:(const float *)samples
                             count:(NSInteger)count
                        sampleRate:(NSInteger)sampleRate
                             error:(NSError * _Nullable * _Nullable)error {
#if !YAYA_HAS_SHERPA_ONNX
  if (error) *error = yaya_sherpa_error(-100, @"当前 iOS 安装包未内置离线语音推理引擎");
  return nil;
#else
  if (!samples || count <= 0) {
    return @"";
  }
  int32_t sr = (int32_t)MAX(8000, sampleRate);
  int32_t n = (int32_t)count;

  if ([_loadedEngineType isEqualToString:@"zipformer-ctc"]) {
    if (_onlineRecognizer == NULL) {
      if (error) *error = yaya_sherpa_error(-4, @"Zipformer 识别器未就绪");
      return nil;
    }
    const SherpaOnnxOnlineStream *stream = SherpaOnnxCreateOnlineStream(_onlineRecognizer);
    if (stream == NULL) {
      if (error) *error = yaya_sherpa_error(-5, @"创建流式解码上下文失败");
      return nil;
    }
    SherpaOnnxOnlineStreamAcceptWaveform(stream, sr, samples, n);
    SherpaOnnxOnlineStreamInputFinished(stream);
    while (SherpaOnnxIsOnlineStreamReady(_onlineRecognizer, stream)) {
      SherpaOnnxDecodeOnlineStream(_onlineRecognizer, stream);
    }
    const SherpaOnnxOnlineRecognizerResult *res = SherpaOnnxGetOnlineStreamResult(_onlineRecognizer, stream);
    NSString *text = (res != NULL && res->text != NULL) ? [NSString stringWithUTF8String:res->text] : @"";
    if (res != NULL) {
      SherpaOnnxDestroyOnlineRecognizerResult(res);
    }
    SherpaOnnxDestroyOnlineStream(stream);
    return text ?: @"";
  }

  if (_offlineRecognizer == NULL) {
    if (error) *error = yaya_sherpa_error(-4, @"离线识别器未就绪");
    return nil;
  }
  const SherpaOnnxOfflineStream *stream = SherpaOnnxCreateOfflineStream(_offlineRecognizer);
  if (stream == NULL) {
    if (error) *error = yaya_sherpa_error(-5, @"创建离线解码上下文失败");
    return nil;
  }
  SherpaOnnxAcceptWaveformOffline(stream, sr, samples, n);
  SherpaOnnxDecodeOfflineStream(_offlineRecognizer, stream);
  const SherpaOnnxOfflineRecognizerResult *res = SherpaOnnxGetOfflineStreamResult(stream);
  NSString *text = (res != NULL && res->text != NULL) ? [NSString stringWithUTF8String:res->text] : @"";
  if (res != NULL) {
    SherpaOnnxDestroyOfflineRecognizerResult(res);
  }
  SherpaOnnxDestroyOfflineStream(stream);
  return text ?: @"";
#endif
}

- (nullable NSString *)addPunctuation:(NSString *)text
                       modelFilePath:(NSString *)modelFilePath
                               mtime:(double)mtime
                          numThreads:(NSInteger)numThreads {
#if !YAYA_HAS_SHERPA_ONNX
  return text;
#else
  if (text.length == 0 || modelFilePath.length == 0) {
    return text;
  }
  if (_offlinePunctuation == NULL ||
      ![_loadedPunctPath isEqualToString:modelFilePath] ||
      _loadedPunctMtime != mtime) {
    if (_offlinePunctuation != NULL) {
      SherpaOnnxDestroyOfflinePunctuation(_offlinePunctuation);
      _offlinePunctuation = NULL;
    }
    SherpaOnnxOfflinePunctuationConfig pcfg;
    memset(&pcfg, 0, sizeof(pcfg));
    pcfg.model.ct_transformer = modelFilePath.UTF8String;
    pcfg.model.num_threads = (int32_t)MAX(1, MIN(2, numThreads));
    pcfg.model.debug = 0;
    pcfg.model.provider = "cpu";
    _offlinePunctuation = SherpaOnnxCreateOfflinePunctuation(&pcfg);
    if (_offlinePunctuation == NULL) {
      _loadedPunctPath = @"";
      _loadedPunctMtime = 0.0;
      return text;
    }
    _loadedPunctPath = [modelFilePath copy];
    _loadedPunctMtime = mtime;
  }

  const char *punctC = SherpaOfflinePunctuationAddPunct(_offlinePunctuation, text.UTF8String);
  if (punctC == NULL) {
    return text;
  }
  NSString *result = [NSString stringWithUTF8String:punctC];
  SherpaOfflinePunctuationFreeText(punctC);
  return result.length > 0 ? result : text;
#endif
}

- (nullable NSArray<NSDictionary<NSString *, NSNumber *> *> *)detectSpeechSegments:(const float *)samples
                                                                             count:(NSInteger)count
                                                                        sampleRate:(NSInteger)sampleRate
                                                                      vadModelPath:(NSString *)vadModelPath
                                                                           vadType:(NSString *)vadType
                                                                             mtime:(double)mtime
                                                                      maxSpeechSec:(float)maxSpeechSec {
#if !YAYA_HAS_SHERPA_ONNX
  return nil;
#else
  if (!samples || count <= 0 || vadModelPath.length == 0) {
    return nil;
  }
  NSString *type = [[vadType lowercaseString] isEqualToString:@"ten-vad"] ? @"ten-vad" : @"silero-vad";
  int32_t sr = (int32_t)MAX(8000, sampleRate);
  float clampedMax = MAX(3.0f, maxSpeechSec);

  if (_vad == NULL ||
      ![_loadedVadPath isEqualToString:vadModelPath] ||
      ![_loadedVadType isEqualToString:type] ||
      _loadedVadMtime != mtime ||
      fabsf(_loadedVadMaxSec - clampedMax) > 0.01f ||
      _loadedVadSampleRate != sr) {
    if (_vad != NULL) {
      SherpaOnnxDestroyVoiceActivityDetector(_vad);
      _vad = NULL;
    }
    SherpaOnnxVadModelConfig vcfg;
    memset(&vcfg, 0, sizeof(vcfg));
    vcfg.sample_rate = sr;
    vcfg.num_threads = 1;
    vcfg.provider = "cpu";
    vcfg.debug = 0;

    if ([type isEqualToString:@"ten-vad"]) {
      vcfg.ten_vad.model = vadModelPath.UTF8String;
      vcfg.ten_vad.threshold = 0.5f;
      vcfg.ten_vad.min_silence_duration = 0.35f;
      vcfg.ten_vad.min_speech_duration = 0.25f;
      vcfg.ten_vad.window_size = 256;
      vcfg.ten_vad.max_speech_duration = clampedMax;
    } else {
      vcfg.silero_vad.model = vadModelPath.UTF8String;
      vcfg.silero_vad.threshold = 0.45f;
      vcfg.silero_vad.min_silence_duration = 0.35f;
      vcfg.silero_vad.min_speech_duration = 0.25f;
      vcfg.silero_vad.window_size = 512;
      vcfg.silero_vad.max_speech_duration = clampedMax;
    }

    float bufferSec = MAX(30.0f, clampedMax * 2.0f);
    _vad = SherpaOnnxCreateVoiceActivityDetector(&vcfg, bufferSec);
    if (_vad == NULL) {
      _loadedVadPath = @"";
      _loadedVadType = @"";
      _loadedVadMtime = 0.0;
      _loadedVadMaxSec = 0.0f;
      _loadedVadSampleRate = 0;
      return nil;
    }
    _loadedVadPath = [vadModelPath copy];
    _loadedVadType = [type copy];
    _loadedVadMtime = mtime;
    _loadedVadMaxSec = clampedMax;
    _loadedVadSampleRate = sr;
  }

  int32_t windowSize = [type isEqualToString:@"ten-vad"] ? 256 : 512;
  SherpaOnnxVoiceActivityDetectorReset(_vad);

  NSInteger pos = 0;
  while (pos + windowSize <= count) {
    SherpaOnnxVoiceActivityDetectorAcceptWaveform(_vad, samples + pos, windowSize);
    pos += windowSize;
  }
  if (pos < count) {
    float tail[512];
    memset(tail, 0, sizeof(tail));
    NSInteger rem = MIN(count - pos, (NSInteger)windowSize);
    memcpy(tail, samples + pos, (size_t)rem * sizeof(float));
    SherpaOnnxVoiceActivityDetectorAcceptWaveform(_vad, tail, windowSize);
  }
  SherpaOnnxVoiceActivityDetectorFlush(_vad);

  NSMutableArray<NSDictionary<NSString *, NSNumber *> *> *segments = [NSMutableArray array];
  while (!SherpaOnnxVoiceActivityDetectorEmpty(_vad)) {
    const SherpaOnnxSpeechSegment *seg = SherpaOnnxVoiceActivityDetectorFront(_vad);
    if (seg != NULL) {
      int64_t segStart = seg->start;
      int32_t segLen = seg->n;
      SherpaOnnxDestroySpeechSegment(seg);
      if (segStart < 0) {
        int64_t delta = -segStart;
        segStart = 0;
        segLen = (delta < segLen) ? (int32_t)(segLen - delta) : 0;
      }
      if (segStart < count && segLen > 0) {
        int64_t clampedEnd = MIN((int64_t)count, segStart + (int64_t)segLen);
        int32_t clampedLen = (int32_t)(clampedEnd - segStart);
        if (clampedLen > 0) {
          [segments addObject:@{
            @"start": @(segStart),
            @"length": @(clampedLen),
          }];
        }
      }
    }
    SherpaOnnxVoiceActivityDetectorPop(_vad);
  }

  SherpaOnnxVoiceActivityDetectorReset(_vad);
  return segments;
#endif
}

@end
