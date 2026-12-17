import React, { useMemo } from 'react';
import {
  Image,
  PixelRatio,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { splitEmojiParts } from '../utils/data';
import {
  buildRichEmojiLines,
  coalesceRichEmojiTokens,
  estimateRichEmojiLineWidth,
} from '../utils/emojiRichText';

export interface RichEmojiTextProps {
  text: string;
  style?: StyleProp<TextStyle>;
  highlightQuery?: string;
  highlightStyle?: StyleProp<TextStyle>;
  emojiSize?: number;
  containerStyle?: StyleProp<ViewStyle>;
  allowFontScaling?: boolean;
  /** 可选最大换行宽（dp），缺省按当前屏幕气泡安全宽自动推导 */
  maxLineWidth?: number;
}

function renderPlainHighlighted(
  content: string,
  qLower: string,
  highlightStyle?: StyleProp<TextStyle>,
): React.ReactNode {
  if (!qLower) return content;
  const lower = content.toLowerCase();
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lower.indexOf(qLower, cursor);
  if (matchIdx === -1) return content;
  let count = 0;
  while (matchIdx !== -1) {
    if (matchIdx > cursor) nodes.push(content.slice(cursor, matchIdx));
    const end = matchIdx + qLower.length;
    nodes.push(
      <Text key={`h-${count++}`} style={highlightStyle}>
        {content.slice(matchIdx, end)}
      </Text>,
    );
    cursor = end;
    matchIdx = lower.indexOf(qLower, cursor);
  }
  if (cursor < content.length) nodes.push(content.slice(cursor));
  return nodes;
}

/**
 * 富文本口袋表情渲染组件：
 * 无图片表情时走原生单 <Text> 零开销路径；含图片表情时拆分为 Flexbox 内联行与容器化图标，
 * 彻底规避 Android Fabric TextLayoutManager 内联 Attachment 在像素舍入下换行掉出气泡的错位问题。
 */
export const RichEmojiText = React.memo(function RichEmojiText({
  text,
  style,
  highlightQuery = '',
  highlightStyle,
  emojiSize,
  containerStyle,
  allowFontScaling = true,
  maxLineWidth,
}: RichEmojiTextProps) {
  const { width: winWidth } = useWindowDimensions();
  const fontScale = PixelRatio.getFontScale();
  const qLower = highlightQuery.trim().toLowerCase();
  const parts = useMemo(() => splitEmojiParts(text), [text]);
  const hasEmoji = useMemo(() => parts.some((p) => typeof p !== 'string'), [parts]);

  const flat = useMemo(() => (StyleSheet.flatten(style) || {}) as TextStyle, [style]);
  const fontSize = typeof flat.fontSize === 'number' && flat.fontSize > 0 ? flat.fontSize : 15;
  const resolvedEmojiSize = emojiSize ?? Math.max(16, Math.round(fontSize * 1.28));
  const rawLineHeight =
    typeof flat.lineHeight === 'number' && flat.lineHeight > 0
      ? flat.lineHeight
      : Math.round(fontSize * 1.44);
  const lineHeight = Math.max(rawLineHeight, resolvedEmojiSize + 2);

  const lines = useMemo(
    () => (hasEmoji ? buildRichEmojiLines(parts, qLower) : []),
    [hasEmoji, parts, qLower],
  );

  if (!hasEmoji) {
    return (
      <Text style={style} allowFontScaling={allowFontScaling}>
        {renderPlainHighlighted(text, qLower, highlightStyle)}
      </Text>
    );
  }

  const effectiveScale = allowFontScaling ? fontScale : 1;
  const scaledBoxHeight = Math.ceil(lineHeight * effectiveScale);
  const scaledEmojiSize = Math.round(resolvedEmojiSize * effectiveScale);
  const emojiBoxWidth = scaledEmojiSize + 2;
  const resolvedMaxWidth =
    typeof maxLineWidth === 'number' && maxLineWidth > 60
      ? Math.floor(maxLineWidth)
      : Math.max(140, Math.floor((winWidth - 24) * 0.74) - 32);
  const singleLineBudget = Math.max(80, resolvedMaxWidth - 16);
  const justifyContent =
    flat.textAlign === 'center' ? 'center' : flat.textAlign === 'right' ? 'flex-end' : 'flex-start';

  const {
    margin,
    marginTop,
    marginBottom,
    marginLeft,
    marginRight,
    marginHorizontal,
    marginVertical,
    ...typoFlat
  } = flat;

  const boxMarginStyle: ViewStyle = {
    ...(margin !== undefined ? { margin } : null),
    ...(marginTop !== undefined ? { marginTop } : null),
    ...(marginBottom !== undefined ? { marginBottom } : null),
    ...(marginLeft !== undefined ? { marginLeft } : null),
    ...(marginRight !== undefined ? { marginRight } : null),
    ...(marginHorizontal !== undefined ? { marginHorizontal } : null),
    ...(marginVertical !== undefined ? { marginVertical } : null),
  };

  const tokenTextStyle: TextStyle = {
    ...typoFlat,
    lineHeight,
    includeFontPadding: false,
    textAlignVertical: 'center',
  };

  return (
    <View style={[styles.linesCol, boxMarginStyle, containerStyle]}>
      {lines.map((line, lineIdx) => {
        if (line.tokens.length === 0) {
          return <View key={`ln-${lineIdx}`} style={{ height: scaledBoxHeight }} />;
        }
        const estWidth = estimateRichEmojiLineWidth(
          line.tokens,
          fontSize * effectiveScale,
          emojiBoxWidth,
        );
        const keepSingleLine = estWidth <= singleLineBudget;
        const renderTokens = keepSingleLine ? coalesceRichEmojiTokens(line.tokens) : line.tokens;
        return (
          <View
            key={`ln-${lineIdx}`}
            style={[
              keepSingleLine ? styles.lineRowNowrap : styles.lineRowWrap,
              !keepSingleLine ? { width: resolvedMaxWidth } : null,
              { justifyContent },
            ]}
          >
            {renderTokens.map((tok, tokIdx) =>
              tok.kind === 'emoji' ? (
                <View
                  key={`em-${lineIdx}-${tokIdx}-${tok.emoji}`}
                  style={[
                    styles.emojiBox,
                    {
                      width: emojiBoxWidth,
                      height: scaledBoxHeight,
                    },
                  ]}
                >
                  <Image
                    source={tok.source}
                    style={{ width: scaledEmojiSize, height: scaledEmojiSize }}
                    resizeMode="contain"
                  />
                </View>
              ) : (
                <Text
                  key={`tx-${lineIdx}-${tokIdx}`}
                  style={[tokenTextStyle, tok.highlighted ? highlightStyle : null]}
                  allowFontScaling={allowFontScaling}
                >
                  {tok.text}
                </Text>
              ),
            )}
          </View>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  linesCol: {
    flexShrink: 1,
  },
  lineRowNowrap: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    alignItems: 'center',
  },
  lineRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  emojiBox: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
