export async function onRequest(context) {
  try {
    let siteKey = context.env?.TURNSTILE_SITE_KEY || '';
    
    // Retrieve configuration from KV
    const turnstileConfig = await KV.get('config:turnstile', 'json');
    if (turnstileConfig) {
      if (turnstileConfig.enabled === false) {
        siteKey = '';
      } else if (turnstileConfig.enabled === true && turnstileConfig.siteKey) {
        siteKey = turnstileConfig.siteKey;
      }
    }

    return new Response(JSON.stringify({ siteKey }), {
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
