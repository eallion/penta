export async function onRequest(context) {
  try {
    const auth = context.request.headers.get('Authorization')?.replace('Bearer ', '');
    const adminConfig = await KV.get('config:admin', 'json') || {};
    if (!auth || !adminConfig.tokenValue || auth !== adminConfig.tokenValue) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (context.request.method === 'GET') {
      const turnstileConfig = await KV.get('config:turnstile', 'json') || {};
      const hasEnv = !!context.env?.TURNSTILE_SITE_KEY;
      
      const enabled = turnstileConfig.hasOwnProperty('enabled') 
        ? turnstileConfig.enabled 
        : hasEnv;
        
      const siteKey = turnstileConfig.siteKey || context.env?.TURNSTILE_SITE_KEY || '';

      return new Response(JSON.stringify({ 
        configured: turnstileConfig.hasOwnProperty('enabled'), 
        config: { enabled, siteKey } 
      }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (context.request.method === 'PUT') {
      const data = await context.request.json();
      const turnstileConfig = {
        enabled: !!data.enabled,
        siteKey: data.siteKey || ''
      };
      
      await KV.put('config:turnstile', JSON.stringify(turnstileConfig));
      return new Response(JSON.stringify({ success: true }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }

    return new Response('Method not allowed', { status: 405 });
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
