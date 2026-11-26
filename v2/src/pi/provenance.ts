// Markdown quote and fence boundaries represent supplied material, not authority.
export function directUserText(message: string) {
  let fence: string | undefined;
  return message
    .split(/\r?\n/u)
    .filter((line) => {
      const text = line.trimStart();
      const marker = /^(`{3,}|~{3,})/u.exec(text)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && !text.slice(marker.length).trim())
          fence = undefined;
        return false;
      }
      if (marker) fence = marker;
      return !marker && !text.startsWith('>');
    })
    .join('\n');
}
