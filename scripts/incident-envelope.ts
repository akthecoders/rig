import {incidentEnvelope, incidentEnvelopeLimit} from '../src/incident-envelope.ts';

if (import.meta.main) {
  if (process.argv.length !== 2 || process.stdin.isTTY) {
    console.error('Pipe one monitoring export bundle as JSON on standard input.');
    process.exitCode = 2;
  } else {
    try {
      const chunks:Buffer[] = [];
      let size = 0;
      for await (const part of process.stdin) {
        const bytes = Buffer.from(part);
        size += bytes.length;
        if (size > incidentEnvelopeLimit) throw Error();
        chunks.push(bytes);
      }
      const raw = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
      const event = incidentEnvelope(raw);
      process.stdout.write(JSON.stringify(event)+'\n');
    } catch {
      console.error('Could not convert the supplied monitoring export. Check its format, size, times and selectors.');
      process.exitCode = 1;
    }
  }
}
