// Only diagnostics go through this filter. Authorized editing payloads stay intact.
export function redactDiagnostic(value) {
  return String(value ?? '')
    .replace(/(https?:\/\/[^\s?]+)\?[^\s]*/giu, '$1?<redacted>')
    .replace(/\bBearer\s+\S+|\bBasic\s+(?=[A-Za-z0-9+/=_-]{8,})(?=[A-Za-z0-9+/=_-]*(?:\d|=))\S+|(?<![a-z0-9_-])(?:sk-[A-Za-z0-9_-]{6,}|AIza[A-Za-z0-9_-]{12,})|(?<![a-z0-9_.-])(?:api[_-]?key|token|secret|password|SESSDATA|bili_jct|ac_time_value)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu, '<redacted>')
    .replace(/wxid_[\w-]+|[\w.-]+@chatroom/giu, '<id>')
    .replace(/(?:[a-z]:[\\/]|(?<![\w:/])\/(?:Users|home|var|tmp|etc|opt|usr|mnt|proc)[\\/])[^\r\n"'<>，；]*/giu, '<path>')
    .replace(/[“「][\s\S]*?(?:[”」]|$)/gu, '<redacted>');
}
