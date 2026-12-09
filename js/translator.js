(function () {
  const cache = new Map();

  function chunkText(text, maxLen = 450) {
    if (!text || text.length <= maxLen) return [text || ""];

    const parts = [];
    let remaining = String(text).trim();

    while (remaining.length > maxLen) {
      let cut = remaining.lastIndexOf(". ", maxLen);
      if (cut < 120) cut = remaining.lastIndexOf(" ", maxLen);
      if (cut < 120) cut = maxLen;

      parts.push(remaining.slice(0, cut + 1).trim());
      remaining = remaining.slice(cut + 1).trim();
    }

    if (remaining) parts.push(remaining);
    return parts;
  }

  async function translateChunk(text, from, to) {
    const key = `${from}|${to}|${text}`;
    if (cache.has(key)) return cache.get(key);

    const url =
      "https://api.mymemory.translated.net/get?q=" +
      encodeURIComponent(text) +
      "&langpair=" +
      encodeURIComponent(from + "|" + to);

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error("Erreur HTTP traduction: " + response.status);
    }

    const data = await response.json();
    const translated = data?.responseData?.translatedText;
    if (!translated || typeof translated !== "string") {
      throw new Error("Réponse de traduction invalide");
    }

    cache.set(key, translated);
    return translated;
  }

  async function translateText(text, from = "en", to = "fr") {
    if (!text || typeof text !== "string") return text;

    const chunks = chunkText(text);
    const translatedChunks = [];
    for (const chunk of chunks) {
      translatedChunks.push(await translateChunk(chunk, from, to));
    }
    return translatedChunks.join(" ");
  }

  window.ThesisTranslator = { translateText };
})();
