// npm run serve
import { main } from './http';

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
