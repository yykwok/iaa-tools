const productionOrigin = 'https://hiyyk.com';
const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

function safeResponse(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
  headers.delete('Set-Cookie');
  return new Response(response.body, { status: response.status, headers });
}

function selectApi(path, env) {
  if (path === '/api/aab-deepseek') return env.DEEPSEEK;
  if (path === '/api/ad-placements/pangle' || path === '/api/ad-placements/unity') return env.AD_PLACEMENTS;
  if (path.startsWith('/api/unity')) return env.UNITY;
}

async function apiResponse(request, env, url) {
  const headers = new Headers();
  const type = request.headers.get('Content-Type');
  if (type) headers.set('Content-Type', type);
  const method = request.method;
  if (!['GET', 'HEAD', 'POST'].includes(method)) {
    return Response.json({ error: '不支持此请求方法。' }, { status: 405, headers: privateHeaders });
  }
  if (method === 'POST') {
    if (request.headers.get('Origin') !== url.origin) {
      return Response.json({ error: '请求来源不正确。' }, { status: 403, headers: privateHeaders });
    }
    headers.set('Origin', productionOrigin);
  }
  const binding = selectApi(url.pathname, env);
  if (!binding) return Response.json({ error: '未找到工具接口。' }, { status: 404, headers: privateHeaders });
  const upstream = new Request(productionOrigin + url.pathname + url.search, {
    method,
    headers,
    ...(method === 'POST' ? { body: request.body, duplex: 'half' } : {}),
    redirect: 'manual',
  });
  return safeResponse(await binding.fetch(upstream));
}

const previewTypes = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  jpg: 'image/jpeg',
};

async function originResponse(request, env, url) {
  const reading = request.method === 'GET' || request.method === 'HEAD';
  if (!reading || url.pathname.startsWith('/__auth/')) {
    return new Response(null, { status: 404, headers: privateHeaders });
  }
  let path = url.pathname;
  const isPreview = env.WORKBENCH_MODE === 'github-preview';
  if (isPreview && path.endsWith('/')) path += 'index.html';
  // A Worker route fetches the original DNS origin for its own hostname.
  // The preview uses the same public GitHub source so it never calls the live login gateway.
  const upstream = isPreview
    ? 'https://raw.githubusercontent.com/yykwok/iaa-tools/main' + path
    : url.href;
  let response = await fetch(upstream, {
    method: request.method,
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  if (response.status >= 300 && response.status < 400 && response.headers.has('Location')) {
    const destination = new URL(response.headers.get('Location'), url);
    if (destination.origin !== url.origin) {
      return new Response(null, { status: 502, headers: privateHeaders });
    }
  }
  response = safeResponse(response);
  if (isPreview && response.ok) {
    const mime = previewTypes[path.split('.').at(-1)];
    if (mime) response.headers.set('Content-Type', mime + (mime.startsWith('text/') ? '; charset=utf-8' : ''));
    if (mime === 'text/html') {
      // Raw GitHub files are sandboxed as downloads. Render this fixed repository as our workbench.
      response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
      response.headers.delete('Content-Disposition');
    }
  }
  if (request.method !== 'GET' || !response.ok) return response;
  if (url.pathname === '/aab/sheet-import.js') {
    const content = (await response.text()).replace('请完成邮箱验证，返回本页后再次点击整理。', '请重新登录工作台，返回本页后再次点击整理。');
    return new Response(content, {
      headers: { ...privateHeaders, 'Content-Type': 'text/javascript; charset=utf-8' },
    });
  }
  if (!response.headers.get('Content-Type')?.includes('text/html')) return response;
  return new HTMLRewriter()
    .on('a.home-logout', { element(el) {
      el.replace('<form method="post" action="/__auth/logout"><button class="home-logout" type="submit">登出</button></form>', { html: true });
    } })
    .on('#sheet-login a', { element(el) {
      el.setAttribute('href', '/__auth/login');
      el.setInnerContent('重新登录工作台（新标签页）');
    } })
    .transform(response);
}

export function serveWorkbench(request, env, url) {
  if (url.pathname.startsWith('/api/')) return apiResponse(request, env, url);
  return originResponse(request, env, url);
}
