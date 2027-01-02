// Runs in a container of its own while packages are installed. It passes on encrypted connections to one host, on one
// port, and refuses everything else.
const http = require('node:http');
const net = require('node:net');

const allowed = process.argv[1];
const server = http.createServer((_, response) => response.writeHead(403).end('only the package registry can be reached\n'));
server.on('connect', (request, client, head) => {
  client.on('error', () => {});
  if (request.url !== `${allowed}:443`) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  const upstream = net.connect(443, allowed, () => {
    client.write('HTTP/1.1 200 OK\r\n\r\n');
    upstream.write(head);
    upstream.pipe(client).pipe(upstream);
  });
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
});
server.listen(3128, '0.0.0.0');
