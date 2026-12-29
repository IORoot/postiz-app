import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { capitalize, uniq } from 'lodash';
import { hostname } from 'os';
import { stripVTControlCharacters } from 'util';
import { GetContainerLogDto } from '@gitroom/nestjs-libraries/dtos/errors/error-log.dto';

const DOCKER_TIMEOUT_MS = 5000;
const READ_LINES = 5000;
const RETURN_LINES = 500;

const PROJECT_LABEL = 'com.docker.compose.project';

// The Postiz container runs these under pm2, which prints all their output as
// one log and starts each line with "0|backend  | ". The lines it repeats when it
// starts have a shortened name: "1|orchestr | "
const POSTIZ_PROCESSES = ['backend', 'orchestrator', 'frontend'];
const PM2_PREFIX = /^\d+\|(\S+)\s*\| ?/;

const ERROR_WORDS = /error|fatal|panic|exception|fail/i;

const HIDDEN = '[hidden]';
const SECRET_NAME = /KEY|SECRET|TOKEN|PASS|PWD/i;
// Shorter values would blank out ordinary text
const MIN_SECRET_LENGTH = 8;
const SECRET_FORMATS: [RegExp, string][] = [
  [/\b(Bearer\s+)[\w.~+/=-]{8,}/gi, `$1${HIDDEN}`],
  // JWT
  [/(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]*/g, HIDDEN],
  // user:password@ in a URL
  [/(\/\/[^\s:/@]*:)[^\s/@]+@/g, `$1${HIDDEN}@`],
  // token="value", "token":"value" and token: 'value', up to the closing quote
  [
    /((?:token|secret|password|api_?key)["']?\s*[=:]\s*(["']))(?:\\.|(?!\2)[^\\])*/gi,
    `$1${HIDDEN}`,
  ],
  // the same inside a JSON string: \"token\":\"value\"
  [
    /((?:token|secret|password|api_?key)\\["']\s*:\s*\\(["']))(?:(?!\\\2).)*/gi,
    `$1${HIDDEN}`,
  ],
  // token=value
  [/((?:token|secret|password|api_?key)=)[^\s"'&,;}\\]+/gi, `$1${HIDDEN}`],
];

interface DockerContainer {
  Id: string;
  Names: string[];
  Labels: Record<string, string>;
}

interface LogSource {
  key: string;
  label: string;
  containerId: string;
  // of the Postiz container: undefined for any other container, null for the
  // lines that belong to none of the processes
  process?: string | null;
}

interface LogLine {
  time: string;
  text: string;
}

@Injectable()
export class ContainerLogsService {
  private readonly _logger = new Logger(ContainerLogsService.name);

  // Empty when the Docker proxy is not set up, so the page stays as it was
  async listSources() {
    return (await this.sources()).map(({ key, label }) => ({ key, label }));
  }

  // Newest first
  async getLog({ source: key, errorsOnly, search }: GetContainerLogDto) {
    const source = (await this.sources()).find((p) => p.key === key);
    if (!source) {
      throw new NotFoundException('Unknown log source');
    }

    const log = await this.docker(
      `/containers/${source.containerId}/logs?stdout=1&stderr=1&timestamps=1&tail=${READ_LINES}`
    );
    const secrets = knownSecrets();
    const searchFor = search?.toLowerCase();

    const lines = parseLines(log)
      .flatMap((line) => linesOfSource(line, source))
      .map((line) => ({ ...line, text: hideSecrets(line.text, secrets) }))
      .filter(
        ({ text }) =>
          (!errorsOnly || ERROR_WORDS.test(text)) &&
          (!searchFor || text.toLowerCase().includes(searchFor))
      );
    return { lines: lines.slice(-RETURN_LINES).reverse() };
  }

  // Only the containers of the compose project Postiz itself runs in. The host
  // can run others, which must never be readable from here.
  private async sources(): Promise<LogSource[]> {
    if (!process.env.DOCKER_PROXY_URL) {
      return [];
    }

    const containers: DockerContainer[] = JSON.parse(
      (await this.docker('/containers/json?all=1')).toString()
    );
    // Docker sets the hostname to the short container id
    const self = containers.find(
      (p) => hostname().length >= 12 && p.Id.startsWith(hostname())
    );
    const project = self?.Labels?.[PROJECT_LABEL];
    if (!project) {
      this._logger.error('Postiz did not find its own compose container');
      throw unavailable();
    }

    const others = containers
      .filter((p) => p !== self && p.Labels?.[PROJECT_LABEL] === project)
      .map((p) => {
        const name = p.Names[0].replace('/', '');
        return { key: name, label: name, containerId: p.Id };
      })
      .sort((a, b) => a.label.localeCompare(b.label));

    return [
      ...POSTIZ_PROCESSES.map((name) => ({
        key: `postiz:${name}`,
        label: capitalize(name),
        containerId: self.Id,
        process: name,
      })),
      {
        key: 'postiz:other',
        label: 'Postiz startup and other',
        containerId: self.Id,
        process: null,
      },
      ...others,
    ];
  }

  private async docker(path: string) {
    try {
      const response = await fetch(`${process.env.DOCKER_PROXY_URL}${path}`, {
        signal: AbortSignal.timeout(DOCKER_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Docker answered ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (err) {
      this._logger.error('Reading from Docker failed', err);
      throw unavailable();
    }
  }
}

const unavailable = () =>
  new ServiceUnavailableException('Container logs are unavailable');

// Without a terminal, Docker sends frames: the stream (0 to 2), three zero bytes,
// the length in four bytes, then the text. With a terminal it sends plain text.
const unframe = (log: Buffer) => {
  if (log.length < 8 || log[0] > 2 || log.readUIntBE(1, 3) !== 0) {
    return log;
  }
  const texts: Buffer[] = [];
  let at = 0;
  while (at + 8 <= log.length) {
    const end = at + 8 + log.readUInt32BE(at + 4);
    texts.push(log.subarray(at + 8, end));
    at = end;
  }
  return Buffer.concat(texts);
};

const parseLines = (log: Buffer): LogLine[] =>
  unframe(log)
    .toString()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const space = line.indexOf(' ');
      return {
        time: line.slice(0, space),
        text: stripVTControlCharacters(line.slice(space + 1)).trimEnd(),
      };
    });

const linesOfSource = (line: LogLine, source: LogSource): LogLine[] => {
  if (source.process === undefined) {
    return [line];
  }
  const prefix = line.text.match(PM2_PREFIX);
  const process =
    (prefix && POSTIZ_PROCESSES.find((name) => name.startsWith(prefix[1]))) ||
    null;
  if (process !== source.process) {
    return [];
  }
  return [
    process ? { ...line, text: line.text.slice(prefix![0].length) } : line,
  ];
};

// The secrets Postiz itself runs with, longest first so that one containing
// another is hidden whole
const knownSecrets = () =>
  uniq(
    Object.entries(process.env).flatMap(([name, value]) => {
      if (!value || name.startsWith('NEXT_PUBLIC_')) {
        return [];
      }
      const url = URL.canParse(value) ? new URL(value) : undefined;
      return [
        // a private key has several lines, and the log is read by line
        ...(SECRET_NAME.test(name) ? value.split(/\r?\n|\\n/) : []),
        ...(url?.password ? [url.password, safeDecode(url.password)] : []),
      ];
    })
  )
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length);

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const hideSecrets = (text: string, secrets: string[]) =>
  SECRET_FORMATS.reduce(
    (result, [format, replacement]) => result.replace(format, replacement),
    secrets.reduce((result, secret) => result.split(secret).join(HIDDEN), text)
  );
