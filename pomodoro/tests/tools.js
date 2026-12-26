const html = Bun.file(new URL('../index.html', import.meta.url));
if (process.argv[2] === 'build') {
  // The source is already a standalone page. Check its embedded JS before packaging.
  const script = (await html.text()).match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script || new Bun.Transpiler({loader:'js'}).transformSync(script).length === 0) {
    throw new Error('Missing script');
  }
  await Bun.write('dist/index.html', html);
  console.log('Standalone page copied to dist/index.html');
} else {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 4173,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/' || path === '/index.html') return new Response(html);
      return new Response('Not found', {status:404});
    }
  });
  console.log(server.url.href);
}
