const sentVideo = /你(?:上次|上回|之前|昨天|前几天)?(?:给我)?(?:发|分享)(?:给我)?(?:过)?的(?:那[个条部]|这[个条部]|.{0,35}(?:视频|链接|B\s*站|BV[\da-z]{10}))/iu;
const bvidPattern = /\b(BV[\da-z]{10})\b/iu;

export const refersToSentVideo = text => sentVideo.test(text ?? '');

export const shareRecallQuery = text => String(text ?? '')
  .replace(/(?:你\s*(?:上次|上回|之前|昨天|前几天)?\s*)?(?:给我)?(?:发|分享)(?:给我)?(?:过)?的\s*(?:那[个条部]|这[个条部])?/gu, ' ')
  .replace(/(?:我(?:刚|已经|也)?看(?:完)?了(?:它)?|(?:真的|真|还|挺|好|很)?(?:不错|好看|好玩|有意思|绝了|喜欢)|怎么样|是哪[个条部])/gu, ' ')
  .replace(/(?:这个|那个|一条|这条|那条|视频|链接|B\s*站)/giu, ' ')
  .replace(/[，。！？、,.!?~～\s]+/gu, ' ')
  .trim();

export function extractShareBvid(text) {
  const match = String(text ?? '').match(bvidPattern);
  return match ? match[1].toLowerCase() : null;
}

export const shareForgetMatches = (body, text) => {
  const cleanBody = String(body ?? '').trim();
  const cleanText = String(text ?? '').trim();
  if (!cleanBody || !cleanText) return false;
  if (cleanBody === cleanText) return true;
  const bvid = extractShareBvid(cleanText);
  return Boolean(bvid && cleanBody.toLowerCase().includes(bvid));
};
