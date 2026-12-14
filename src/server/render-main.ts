// The render service's entry point (Dockerfile.render): see render-service.ts.
import { main } from './render-service';

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
