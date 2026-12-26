import { createApp } from './app.js';
import { aiReady } from './ai.js';
import { resumeImports } from './importer.js';
import { keepYtdlpFresh } from './update.js';

const port = Number(process.env.PORT) || 3000;
const open = !process.env.APP_PASSWORD;
const host = open ? '127.0.0.1' : process.env.HOST || '0.0.0.0';
createApp().listen(port, host, (err) => {
  if (err) { console.error(err.message); process.exit(1); }
  console.log(`Larder is running at http://localhost:${port}`);
  resumeImports();
  keepYtdlpFresh();
  if (open) console.log('No APP_PASSWORD set, so only this computer can open it.');
  if (!aiReady()) console.log('No ANTHROPIC_API_KEY set: photo and video reading, AI planning and pan versions are off.');
});
