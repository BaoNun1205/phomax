import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { BlockList } from 'node:net';
import { networkInterfaces } from 'node:os';
import { pipeline } from 'node:stream/promises';
import qrcode from 'qrcode-generator';

function localNetworks() {
  const privateAddresses = new BlockList();
  privateAddresses.addSubnet('10.0.0.0', 8);
  privateAddresses.addSubnet('172.16.0.0', 12);
  privateAddresses.addSubnet('192.168.0.0', 16);
  const preference = name => /wi[- ]?fi|wireless|wlan/i.test(name) ? 0 : /ethernet/i.test(name) ? 1 : 2;
  return Object.entries(networkInterfaces()).flatMap(([name, interfaces]) => interfaces.flatMap(info => {
    if (info.internal || info.family !== 'IPv4' || !info.cidr || !privateAddresses.check(info.address)) return [];
    return [{ name, address: info.address, prefix: Number(info.cidr.split('/')[1]) }];
  })).sort((a, b) => preference(a.name) - preference(b.name));
}

async function sendVideo(request, response, readVideo) {
  const { file, metadata } = await readVideo();
  const video = await open(file, 'r');
  try {
    const { size } = await video.stat();
    response.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Disposition': `attachment; filename="${metadata.filename}"`,
      'Content-Length': size
    });
    if (request.method === 'HEAD') response.end();
    else await pipeline(video.createReadStream(), response);
  } finally {
    await video.close();
  }
}

export class PhoneWifi {
  constructor({ networks = localNetworks, ttlMs = 10 * 60_000, port = 3211 } = {}) {
    this.networks = networks;
    this.ttlMs = ttlMs;
    this.port = port;
    this.servers = new Set();
    this.current = null;
    this.closed = false;
    this.pending = Promise.resolve();
  }

  share(readVideo, address) {
    const result = this.pending.then(() => this.createShare(readVideo, address));
    this.pending = result.catch(() => {});
    return result;
  }

  async createShare(readVideo, address) {
    const networks = this.networks();
    const network = address === undefined ? networks[0] : networks.find(entry => entry.address === address);
    if (!network) throw new Error('Chưa tìm thấy mạng Wi-Fi hoặc mạng nội bộ phù hợp trên máy tính.');
    await readVideo();
    if (this.closed) throw new Error('Phomax đang đóng.');

    const subnet = new BlockList();
    subnet.addSubnet(network.address, network.prefix);
    const token = randomBytes(24).toString('base64url');
    const previous = this.current;
    const server = previous?.address === network.address ? previous.server : await this.listen(network.address);
    if (this.closed) throw new Error('Phomax đang đóng.');
    const host = `${network.address}:${server.address().port}`;
    const url = `http://${host}/${token}`;
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();

    clearTimeout(previous?.timer);
    if (previous?.server.listening && previous.server !== server) previous.server.close();
    const expiresAt = Date.now() + this.ttlMs;
    const share = { server, address: network.address, host, token, subnet, expiresAt, readVideo };
    this.current = share;
    share.timer = setTimeout(() => {
      if (this.current !== share) return;
      this.current = null;
      server.close();
    }, this.ttlMs);
    share.timer.unref();
    return {
      url, expiresAt, qrSvg: qr.createSvgTag({ cellSize: 6 }), address: network.address,
      networks: networks.map(({ name, address }) => ({ name, address }))
    };
  }

  async listen(address) {
    const server = createServer((request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      const share = this.current;
      if (share?.server !== server || Date.now() >= share.expiresAt || request.headers.host !== share.host || request.url !== `/${share.token}` ||
          !['GET', 'HEAD'].includes(request.method) || !request.socket.remoteAddress || !share.subnet.check(request.socket.remoteAddress)) {
        response.writeHead(404).end();
        return;
      }
      sendVideo(request, response, share.readVideo).catch(() => {
        if (response.headersSent) response.destroy();
        else response.writeHead(404).end();
      });
    });
    server.setTimeout(30_000, socket => socket.destroy());
    try {
      server.listen(this.port, address);
      await once(server, 'listening');
      if (this.closed) throw new Error('Phomax đang đóng.');
      this.servers.add(server);
      server.once('close', () => {
        this.servers.delete(server);
        if (this.current?.server === server) {
          clearTimeout(this.current.timer);
          this.current = null;
        }
      });
      return server;
    } catch (error) {
      if (server.listening) server.close();
      if (error.code === 'EADDRINUSE') throw new Error(`Cổng tải video QR ${this.port} đang được dùng.`);
      if (error.code === 'EACCES' || error.code === 'EADDRNOTAVAIL') {
        throw new Error('Chưa mở được kết nối trên mạng đã chọn. Hãy kiểm tra kết nối mạng hoặc chọn mạng khác.');
      }
      throw error;
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.current?.timer);
    this.current = null;
    for (const server of this.servers) {
      if (server.listening) server.close();
      server.closeAllConnections();
    }
  }
}
