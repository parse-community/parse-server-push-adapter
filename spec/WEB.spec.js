import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import log from 'npmlog';
import WEB from '../src/WEB.js';

const endpoint = 'https://push.example.com/push/subscription-id?token=abc';

function createKeyPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const privateKey = ecdh.getPrivateKey();
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: Buffer.concat([Buffer.alloc(32 - privateKey.length), privateKey]).toString('base64url'),
  };
}

function createSubscription() {
  return {
    endpoint,
    keys: {
      p256dh: createKeyPair().publicKey,
      auth: crypto.randomBytes(16).toString('base64url'),
    },
  };
}

function createVapidDetails() {
  return { subject: 'mailto:test@example.com', ...createKeyPair() };
}

const vapidDetails = {
  subject: 'test@example.com',
  publicKey: 'publicKey',
  privateKey: 'privateKey',
};

function mockSender() {
  return spyOn(WEB, 'sendNotifications').and.callFake((payload, tokens, options) => {
    const { success } = options;
    const response = {
      sent: success ? tokens.length : 0,
      failed: !success ? tokens.length : 0,
      results: tokens.map(() => {
        return {
          result: success ? 201 : undefined,
          error: !success ? 'push subscription has unsubscribed or expired.' : undefined,
        };
      }),
    };
    return Promise.resolve(response);
  });
}

function mockHttpsRequest(statusCode, responseBody = '') {
  const requests = [];
  spyOn(https, 'request').and.callFake((options, callback) => {
    const chunks = [];
    const request = new EventEmitter();
    request.write = (chunk) => {
      chunks.push(Buffer.from(chunk));
      return true;
    };
    request.end = () => {
      requests.push({ options, body: Buffer.concat(chunks) });
      const response = new EventEmitter();
      response.statusCode = statusCode;
      response.headers = {};
      callback(response);
      response.emit('data', responseBody);
      response.emit('end');
    };
    return request;
  });
  return requests;
}

function decodeVapidAuthorization(authorization) {
  const [, token, publicKey] = authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  return { claims, publicKey };
}

describe('WEB', () => {
  it('can initialize', () => {
    const args = { vapidDetails };
    const web = new WEB(args);
    expect(web.options.vapidDetails).toBe(args.vapidDetails);
  });

  it('can throw on initializing with invalid args', () => {
    expect(function() { new WEB(123); }).toThrow();
    expect(function() { new WEB({ apisKey: 'apiKey' }); }).toThrow();
    expect(function() { new WEB(undefined); }).toThrow();
  });

  it('does log on invalid payload', async () => {
    const spy = spyOn(log, 'warn');
    const web = new WEB({ vapidDetails });
    web.send();
    expect(spy).toHaveBeenCalledWith('parse-server-push-adapter WEB', 'invalid push payload');
  });

  it('can send successful WEB request', async () => {
    const spy = spyOn(log, 'verbose');

    const web = new WEB({ vapidDetails: 'apiKey' });
    spyOn(WEB, 'sendNotifications').and.callFake(() => {
      return Promise.resolve({
        sent: 1,
        failed: 0,
        results: [{ result: 201 }],
      });
    });
    const data = { data: { alert: 'alert' } };
    const devices = [{ deviceToken: 'token' }];
    const response = await web.send(data, devices);
    expect(WEB.sendNotifications).toHaveBeenCalled();
    const args = WEB.sendNotifications.calls.first().args;
    expect(args.length).toEqual(3);
    expect(args[0]).toEqual(data.data);
    expect(args[1]).toEqual(['token']);
    expect(args[2].vapidDetails).toEqual('apiKey');
    expect(spy).toHaveBeenCalled();
    expect(response).toEqual([{
      device: { deviceToken: 'token', deviceType: 'web' },
      response: 201,
      transmitted: true
    }]);
  });

  it('can send failed WEB request', async () => {
    const spy = spyOn(log, 'error');

    const web = new WEB({ vapidDetails: 'apiKey' });
    spyOn(WEB, 'sendNotifications').and.callFake(() => {
      return Promise.resolve({
        sent: 0,
        failed: 1,
        results: [{ error: 'push subscription has unsubscribed or expired.' }],
      });
    });
    const data = { data: { alert: 'alert' } };
    const devices = [{ deviceToken: 'token' }];
    const response = await web.send(data, devices);
    expect(WEB.sendNotifications).toHaveBeenCalled();
    const args = WEB.sendNotifications.calls.first().args;
    expect(args.length).toEqual(3);
    expect(args[0]).toEqual(data.data);
    expect(args[1]).toEqual(['token']);
    expect(args[2].vapidDetails).toEqual('apiKey');
    expect(spy).toHaveBeenCalled();
    expect(response).toEqual([{
      device: { deviceToken: 'token', deviceType: 'web' },
      response: 'push subscription has unsubscribed or expired.',
      transmitted: false
    }]);
  });

  it('can send multiple successful WEB request', async () => {
    const web = new WEB({ vapidDetails: 'apiKey', success: true });
    const data = { data: { alert: 'alert' } };
    const devices = [
      { deviceToken: 'token1' },
      { deviceToken: 'token2' },
      { deviceToken: 'token3' },
      { deviceToken: 'token4' },
      { deviceToken: 'token5' },
    ];
    mockSender();
    const response = await web.send(data, devices);
    expect(Array.isArray(response)).toBe(true);
    expect(response.length).toEqual(devices.length);
    response.forEach((res, index) => {
      expect(res.transmitted).toEqual(true);
      expect(res.device).toEqual(devices[index]);
    });
  });

  it('can send multiple failed WEB request', async () => {
    const spy = spyOn(log, 'error');

    const web = new WEB({ vapidDetails: 'apiKey', success: false });
    const data = { data: { alert: 'alert' } };
    const devices = [
      { deviceToken: 'token1' },
      { deviceToken: 'token2' },
      { deviceToken: 'token3' },
      { deviceToken: 'token4' },
      { deviceToken: 'token5' },
    ];
    mockSender();
    const response = await web.send(data, devices);
    expect(Array.isArray(response)).toBe(true);
    expect(response.length).toEqual(devices.length);
    response.forEach((res, index) => {
      expect(res.transmitted).toEqual(false);
      expect(res.device).toEqual(devices[index]);
    });
    expect(spy).toHaveBeenCalledWith('parse-server-push-adapter WEB', 'send errored: %d out of %d failed with error %s', 5, 5, 'push subscription has unsubscribed or expired.');
  });

  it('can run successful payload', async () => {
    const requests = mockHttpsRequest(201);
    const payload = { alert: 'alert' };
    const deviceTokens = [JSON.stringify(createSubscription())];
    const options = { vapidDetails: createVapidDetails() };
    const response = await WEB.sendNotifications(payload, deviceTokens, options);
    expect(response).toEqual({ sent: 1, failed: 0, results: [{ result: 201 }] });
    expect(https.request).toHaveBeenCalledTimes(1);
    const { options: request, body } = requests[0];
    expect(request.method).toEqual('POST');
    expect(request.hostname).toEqual('push.example.com');
    expect(request.path).toEqual('/push/subscription-id?token=abc');
    expect(request.headers.TTL).toEqual(2419200);
    expect(request.headers.Urgency).toEqual('normal');
    expect(request.headers['Content-Encoding']).toEqual('aes128gcm');
    expect(request.headers['Content-Type']).toEqual('application/octet-stream');
    expect(request.headers['Content-Length']).toEqual(body.length);
    expect(body.length).toBeGreaterThan(JSON.stringify(payload).length);
    expect(body.includes(JSON.stringify(payload))).toBe(false);
    const { claims, publicKey } = decodeVapidAuthorization(request.headers.Authorization);
    expect(publicKey).toEqual(options.vapidDetails.publicKey);
    expect(claims.aud).toEqual('https://push.example.com');
    expect(claims.sub).toEqual('mailto:test@example.com');
  });

  it('can run failed payload', async () => {
    mockHttpsRequest(410, 'push subscription has unsubscribed or expired.');
    const payload = { alert: 'alert' };
    const deviceTokens = [JSON.stringify(createSubscription())];
    const options = { vapidDetails: createVapidDetails() };
    const response = await WEB.sendNotifications(payload, deviceTokens, options);
    expect(response).toEqual({
      sent: 0,
      failed: 1,
      results: [{ error: 'push subscription has unsubscribed or expired.' }],
    });
    expect(https.request).toHaveBeenCalledTimes(1);
  });

  it('can run successful payload with wrong types', async () => {
    const requests = mockHttpsRequest(201);
    const payload = JSON.stringify({ alert: 'alert' });
    const deviceTokens = [createSubscription()];
    const options = { vapidDetails: createVapidDetails() };
    const response = await WEB.sendNotifications(payload, deviceTokens, options);
    expect(response).toEqual({ sent: 1, failed: 0, results: [{ result: 201 }] });
    const { options: request, body } = requests[0];
    expect(request.headers['Content-Length']).toEqual(body.length);
    expect(body.length).toBeGreaterThan(payload.length);
  });

  it('can send WEB request with configured options', async () => {
    const requests = mockHttpsRequest(201);
    const web = new WEB({ vapidDetails: createVapidDetails(), TTL: 60, urgency: 'high', topic: 'news' });
    const devices = [{ deviceToken: JSON.stringify(createSubscription()) }];
    const response = await web.send({ data: { alert: 'alert' } }, devices);
    expect(response).toEqual([{
      device: { deviceToken: devices[0].deviceToken, deviceType: 'web' },
      response: 201,
      transmitted: true
    }]);
    const { headers } = requests[0].options;
    expect(headers.TTL).toEqual(60);
    expect(headers.Urgency).toEqual('high');
    expect(headers.Topic).toEqual('news');
  });
});
