import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const PURE_NODE_RELEASE_STORAGE = true;

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const MUTABLE_CACHE_CONTROL = 'no-store, max-age=0';
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 250;
const EMPTY_PAYLOAD_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const VIRTUAL_HOST_BUCKET_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function errorStatus(error) {
  return error?.$metadata?.httpStatusCode ?? error?.statusCode;
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function hmacHex(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

function awsEncodeUriComponent(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function formatAmzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

export function decodeXmlEntities(text) {
  return String(text).replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
    (match, dec, hex, named) => {
      if (dec !== undefined) {
        const codePoint = Number.parseInt(dec, 10);
        return codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
      }
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16);
        return codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
      }
      switch (named) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          return match;
      }
    },
  );
}

function parseListObjectsV2Xml(xml) {
  const keys = [];
  const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  let contentMatch;
  while ((contentMatch = contentsRe.exec(xml)) !== null) {
    const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(contentMatch[1]);
    if (keyMatch) {
      keys.push(decodeXmlEntities(keyMatch[1]));
    }
  }
  const truncatedMatch = /<IsTruncated>([\s\S]*?)<\/IsTruncated>/.exec(xml);
  const isTruncated = truncatedMatch ? decodeXmlEntities(truncatedMatch[1]).trim() === 'true' : false;
  const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
  const nextContinuationToken = tokenMatch ? decodeXmlEntities(tokenMatch[1]) : undefined;
  return { keys, isTruncated, nextContinuationToken };
}

export function buildS3RequestTarget(config, fullObjectKey, queryParams = []) {
  if (!config?.endpoint || typeof config.endpoint !== 'string') {
    throw new Error('缺少 S3 endpoint 配置');
  }
  if (!config?.bucket || typeof config.bucket !== 'string') {
    throw new Error('缺少 S3 bucket 配置');
  }
  const parsed = new URL(config.endpoint);
  const baseSegments = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  const keySegments = fullObjectKey ? fullObjectKey.split('/') : [];
  const forcePathStyle = config.forcePathStyle !== false;

  let originHost;
  let pathSegments;
  if (forcePathStyle) {
    originHost = parsed.host;
    pathSegments = [...baseSegments, config.bucket, ...keySegments];
  } else {
    if (!VIRTUAL_HOST_BUCKET_RE.test(config.bucket)) {
      throw new Error(
        `forcePathStyle=false 要求 bucket 名称为合法 TLS 子域名标签: ${config.bucket}`,
      );
    }
    originHost = `${config.bucket}.${parsed.host}`;
    pathSegments = [...baseSegments, ...keySegments];
  }

  const canonicalUri =
    pathSegments.length > 0
      ? `/${pathSegments.map((segment) => awsEncodeUriComponent(segment)).join('/')}`
      : '/';

  const encodedQueryEntries = queryParams
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => [awsEncodeUriComponent(key), awsEncodeUriComponent(value)])
    .sort((a, b) => {
      if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
      if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
      return 0;
    });
  const canonicalQueryString = encodedQueryEntries.map(([k, v]) => `${k}=${v}`).join('&');
  const url = `${parsed.protocol}//${originHost}${canonicalUri}${canonicalQueryString ? `?${canonicalQueryString}` : ''}`;

  return {
    url,
    host: originHost.toLowerCase(),
    canonicalUri,
    canonicalQueryString,
  };
}

export function signAwsV4Request({
  method,
  config,
  fullObjectKey,
  queryParams = [],
  headers = {},
  body,
  now = new Date(),
}) {
  const credentials = config?.credentials;
  if (!credentials?.accessKeyId || !credentials?.secretAccessKey) {
    throw new Error('缺少 S3 访问凭证');
  }
  const region = config.region || 'us-east-1';
  const target = buildS3RequestTarget(config, fullObjectKey, queryParams);
  const bodyBuffer =
    body === undefined || body === null
      ? null
      : Buffer.isBuffer(body)
        ? body
        : Buffer.from(body);
  const payloadHash = bodyBuffer && bodyBuffer.length > 0 ? sha256Hex(bodyBuffer) : EMPTY_PAYLOAD_SHA256;
  const amzDate = formatAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);

  const normalizedHeaders = new Map();
  normalizedHeaders.set('host', target.host);
  normalizedHeaders.set('x-amz-content-sha256', payloadHash);
  normalizedHeaders.set('x-amz-date', amzDate);
  if (credentials.sessionToken) {
    normalizedHeaders.set('x-amz-security-token', String(credentials.sessionToken));
  }
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined || rawValue === null) continue;
    normalizedHeaders.set(rawKey.toLowerCase(), String(rawValue).trim().replace(/\s+/g, ' '));
  }

  const sortedHeaderKeys = [...normalizedHeaders.keys()].sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((key) => `${key}:${normalizedHeaders.get(key)}\n`)
    .join('');
  const signedHeaders = sortedHeaderKeys.join(';');
  const canonicalRequest = [
    method,
    target.canonicalUri,
    target.canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = hmacHex(kSigning, stringToSign);

  const requestHeaders = {};
  for (const [key, value] of normalizedHeaders.entries()) {
    if (key === 'host') continue;
    requestHeaders[key] = value;
  }
  requestHeaders.authorization =
    `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: target.url,
    host: target.host,
    canonicalUri: target.canonicalUri,
    canonicalQueryString: target.canonicalQueryString,
    canonicalRequest,
    signedHeaders,
    headers: requestHeaders,
    body: bodyBuffer,
  };
}

function collectResponseMetadata(headers) {
  const metadata = {};
  for (const [rawKey, value] of headers.entries()) {
    const key = rawKey.toLowerCase();
    if (key.startsWith('x-amz-meta-')) {
      metadata[key.slice('x-amz-meta-'.length)] = value;
    }
  }
  return metadata;
}

function buildMetadataHeaders(metadata) {
  const result = {};
  if (!metadata || typeof metadata !== 'object') return result;
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined || value === null) continue;
    result[`x-amz-meta-${key.toLowerCase()}`] = String(value);
  }
  return result;
}

function isRealAwsSdkClient(client) {
  return Boolean(client && typeof client.middlewareStack?.clone === 'function');
}

function createLightweightCommand(name, input) {
  return { name, input };
}

export function normalizeReleaseObjectKey(prefix, relativeKey) {
  const cleanPrefix = String(prefix ?? '').replace(/^\/+|\/+$/g, '');
  const cleanRelative = String(relativeKey ?? '').replace(/^\/+/, '');
  if (
    !cleanRelative ||
    cleanRelative.includes('\\') ||
    cleanRelative.split('/').some((segment) => segment === '..' || segment === '')
  ) {
    throw new Error(`非法发布对象路径: ${relativeKey}`);
  }
  return cleanPrefix ? `${cleanPrefix}/${cleanRelative}` : cleanRelative;
}

export function contentTypeForReleaseFile(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.zip')) return 'application/zip';
  if (lower.endsWith('.dmg')) return 'application/x-apple-diskimage';
  if (lower.endsWith('.exe')) return 'application/vnd.microsoft.portable-executable';
  return 'application/octet-stream';
}

export class MekaReleaseStorage {
  constructor(config, client = null, options = {}) {
    this.config = config;
    this.client = client;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.sleepImpl =
      options.sleepImpl ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowImpl = options.nowImpl ?? (() => new Date());
    this._sdkClientPromise = null;
  }

  objectKey(relativeKey) {
    return normalizeReleaseObjectKey(this.config.prefix, relativeKey);
  }

  cdnUrl(relativeKey) {
    return `${this.config.cdnBase.replace(/\/+$/, '')}/${String(relativeKey).replace(/^\/+/, '')}`;
  }

  async _sendCustomClientCommand(commandName, input) {
    if (isRealAwsSdkClient(this.client)) {
      const sdk = await import('@aws-sdk/client-s3');
      const CommandCtor = sdk[commandName];
      return this.client.send(new CommandCtor(input));
    }
    return this.client.send(createLightweightCommand(commandName, input));
  }

  async _getSdkClient() {
    if (this.client) return this.client;
    if (!this._sdkClientPromise) {
      this._sdkClientPromise = (async () => {
        const { S3Client } = await import('@aws-sdk/client-s3');
        return new S3Client({
          endpoint: this.config.endpoint,
          region: this.config.region,
          credentials: { ...this.config.credentials },
          forcePathStyle: this.config.forcePathStyle,
        });
      })();
    }
    return this._sdkClientPromise;
  }

  async _request({ method, fullObjectKey, queryParams = [], headers = {}, body, allowNotFound = false }) {
    let lastError;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      const signed = signAwsV4Request({
        method,
        config: this.config,
        fullObjectKey,
        queryParams,
        headers,
        body,
        now: this.nowImpl(),
      });
      try {
        const response = await this.fetchImpl(signed.url, {
          method,
          headers: signed.headers,
          ...(signed.body !== null ? { body: signed.body } : {}),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (allowNotFound && response.status === 404) {
          try {
            await response.body?.cancel?.();
          } catch {
          }
          return null;
        }
        if (response.status >= 500 && response.status < 600) {
          const detail = (await response.text().catch(() => '')).slice(0, 200);
          const error = new Error(
            `RustFS ${method} 失败 (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
          );
          error.statusCode = response.status;
          lastError = error;
          if (attempt < this.maxAttempts) {
            await this.sleepImpl(this.retryBaseMs * (2 ** (attempt - 1)));
            continue;
          }
          throw error;
        }
        if (!response.ok) {
          const detail = (await response.text().catch(() => '')).slice(0, 200);
          const error = new Error(
            `RustFS ${method} 失败 (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
          );
          error.statusCode = response.status;
          throw error;
        }
        return response;
      } catch (error) {
        if (error?.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
          throw error;
        }
        lastError = error;
        if (attempt < this.maxAttempts) {
          await this.sleepImpl(this.retryBaseMs * (2 ** (attempt - 1)));
          continue;
        }
        throw lastError;
      }
    }
    throw lastError;
  }

  async head(relativeKey) {
    const Key = this.objectKey(relativeKey);
    if (this.client) {
      try {
        const result = await this._sendCustomClientCommand('HeadObjectCommand', {
          Bucket: this.config.bucket,
          Key,
        });
        return {
          key: Key,
          size: Number(result.ContentLength) || 0,
          metadata: result.Metadata ?? {},
          etag: result.ETag,
          lastModified: result.LastModified,
        };
      } catch (error) {
        if (errorStatus(error) === 404 || error?.name === 'NotFound' || error?.name === 'NoSuchKey') {
          return null;
        }
        throw error;
      }
    }

    const response = await this._request({
      method: 'HEAD',
      fullObjectKey: Key,
      allowNotFound: true,
    });
    if (!response) return null;
    const lastModifiedHeader = response.headers.get('last-modified');
    return {
      key: Key,
      size: Number(response.headers.get('content-length')) || 0,
      metadata: collectResponseMetadata(response.headers),
      etag: response.headers.get('etag') ?? undefined,
      lastModified: lastModifiedHeader ? new Date(lastModifiedHeader) : undefined,
    };
  }

  async getBuffer(relativeKey) {
    const Key = this.objectKey(relativeKey);
    if (this.client) {
      const result = await this._sendCustomClientCommand('GetObjectCommand', {
        Bucket: this.config.bucket,
        Key,
      });
      if (!result.Body) throw new Error(`RustFS 返回空对象体: ${relativeKey}`);
      return Buffer.from(await result.Body.transformToByteArray());
    }

    const response = await this._request({
      method: 'GET',
      fullObjectKey: Key,
    });
    const bytes = await response.arrayBuffer();
    return Buffer.from(bytes);
  }

  async deleteObject(relativeKey) {
    const Key = this.objectKey(relativeKey);
    if (this.client) {
      await this._sendCustomClientCommand('DeleteObjectCommand', {
        Bucket: this.config.bucket,
        Key,
      });
      return;
    }

    const response = await this._request({
      method: 'DELETE',
      fullObjectKey: Key,
    });
    try {
      await response.body?.cancel?.();
    } catch {
    }
  }

  async listKeys(relativePrefix) {
    const keys = [];
    let continuationToken;
    const fullPrefix = this.objectKey(relativePrefix);

    if (this.client) {
      do {
        const result = await this._sendCustomClientCommand('ListObjectsV2Command', {
          Bucket: this.config.bucket,
          Prefix: fullPrefix,
          ContinuationToken: continuationToken,
        });
        for (const object of result.Contents ?? []) {
          if (object.Key) keys.push(object.Key);
        }
        if (result.IsTruncated && !result.NextContinuationToken) {
          throw new Error(`RustFS 分页响应缺少 continuation token: ${relativePrefix}`);
        }
        continuationToken = result.IsTruncated ? result.NextContinuationToken : undefined;
      } while (continuationToken);
    } else {
      do {
        const queryParams = [
          ['list-type', '2'],
          ['prefix', fullPrefix],
          ...(continuationToken !== undefined ? [['continuation-token', continuationToken]] : []),
        ];
        const response = await this._request({
          method: 'GET',
          fullObjectKey: '',
          queryParams,
        });
        const xml = await response.text();
        const parsed = parseListObjectsV2Xml(xml);
        keys.push(...parsed.keys);
        if (parsed.isTruncated && !parsed.nextContinuationToken) {
          throw new Error(`RustFS 分页响应缺少 continuation token: ${relativePrefix}`);
        }
        continuationToken = parsed.isTruncated ? parsed.nextContinuationToken : undefined;
      } while (continuationToken);
    }

    const configuredPrefix = String(this.config.prefix ?? '').replace(/^\/+|\/+$/g, '');
    if (!configuredPrefix) return keys;
    const prefixWithSlash = `${configuredPrefix}/`;
    return keys.map((key) => {
      if (!key.startsWith(prefixWithSlash)) {
        throw new Error(`RustFS 返回了发布前缀外的对象: ${key}`);
      }
      return key.slice(prefixWithSlash.length);
    });
  }

  async getText(relativeKey) {
    return (await this.getBuffer(relativeKey)).toString('utf8');
  }

  async download(relativeKey, targetPath) {
    const Key = this.objectKey(relativeKey);
    if (this.client) {
      const result = await this._sendCustomClientCommand('GetObjectCommand', {
        Bucket: this.config.bucket,
        Key,
      });
      if (!result.Body) throw new Error(`RustFS 返回空对象体: ${relativeKey}`);
      const body = result.Body instanceof Readable ? result.Body : Readable.from(result.Body);
      await pipeline(body, fs.createWriteStream(targetPath));
      return;
    }

    const response = await this._request({
      method: 'GET',
      fullObjectKey: Key,
    });
    if (!response.body) {
      const bytes = Buffer.from(await response.arrayBuffer());
      fs.writeFileSync(targetPath, bytes);
      return;
    }
    const stream =
      response.body instanceof Readable
        ? response.body
        : typeof response.body.getReader === 'function'
          ? Readable.fromWeb(response.body)
          : Readable.from(response.body);
    await pipeline(stream, fs.createWriteStream(targetPath));
  }

  async putFile(relativeKey, localPath, options = {}) {
    const [{ Upload }, sdkClient] = await Promise.all([
      import('@aws-sdk/lib-storage'),
      this._getSdkClient(),
    ]);
    const upload = new Upload({
      client: sdkClient,
      params: {
        Bucket: this.config.bucket,
        Key: this.objectKey(relativeKey),
        Body: fs.createReadStream(localPath),
        ContentLength: fs.statSync(localPath).size,
        ContentType: options.contentType ?? contentTypeForReleaseFile(localPath),
        CacheControl: options.cacheControl ?? IMMUTABLE_CACHE_CONTROL,
        Metadata: options.metadata,
      },
      queueSize: 4,
      partSize: 8 * 1024 * 1024,
      leavePartsOnError: false,
    });
    await upload.done();
  }

  async putText(relativeKey, text, options = {}) {
    const Key = this.objectKey(relativeKey);
    const contentType = options.contentType ?? 'application/json; charset=utf-8';
    const cacheControl = options.cacheControl ?? MUTABLE_CACHE_CONTROL;
    if (this.client) {
      await this._sendCustomClientCommand('PutObjectCommand', {
        Bucket: this.config.bucket,
        Key,
        Body: Buffer.from(text, 'utf8'),
        ContentType: contentType,
        CacheControl: cacheControl,
        Metadata: options.metadata,
      });
      return;
    }

    const response = await this._request({
      method: 'PUT',
      fullObjectKey: Key,
      headers: {
        'content-type': contentType,
        'cache-control': cacheControl,
        ...buildMetadataHeaders(options.metadata),
      },
      body: Buffer.from(text, 'utf8'),
    });
    try {
      await response.body?.cancel?.();
    } catch {
    }
  }
}

export function createMekaReleaseStorage(config, options) {
  return new MekaReleaseStorage(config, null, options);
}

export const RELEASE_CACHE_CONTROL = Object.freeze({
  immutable: IMMUTABLE_CACHE_CONTROL,
  mutable: MUTABLE_CACHE_CONTROL,
});
