(function () {
  const defaults = {
    copyThesisPrompt: true
  };

  const params = new URLSearchParams(window.location.search);
  const features = {};

  for (const [key, defaultValue] of Object.entries(defaults)) {
    const urlValue = params.get("ff_" + key);
    if (urlValue !== null) {
      features[key] = urlValue === "1" || urlValue === "true";
      continue;
    }

    try {
      const stored = localStorage.getItem("ff_" + key);
      if (stored !== null) {
        features[key] = stored === "1" || stored === "true";
        continue;
      }
    } catch (_) {
      // localStorage indisponible : on garde la valeur par défaut
    }

    features[key] = defaultValue;
  }

  window.APP_FEATURES = features;
})();
