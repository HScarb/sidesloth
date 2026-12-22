/** URL.canParse came with Chrome 120; the extension still runs in 116. */
export function parseUrl(url: string, base?: string): URL | null {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}
