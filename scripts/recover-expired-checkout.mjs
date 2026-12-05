// Server-side maintenance only. Review is the default. No public route.
import { z } from 'zod';
import { PrismaClient } from '@prisma/client';
import { createExpiredCheckoutRecovery, expiredCheckoutRecoveryInput } from '../lib/retail-rewards/checkout-expired-recovery.mjs';
import { PILOT_PREPARATION_SESSION_SELECT } from '../lib/retail-rewards/pilot-preparation-context.mjs';
import { readUnpaidShopperStripePreparationConfig } from '../lib/retail-rewards/unpaid-shopper-stripe-preparation-provider.mjs';
import { createExpiredCheckoutRecoveryProvider } from '../lib/retail-rewards/checkout-expired-recovery-provider.mjs';
const args=process.argv.slice(2), mode=args[0]; let db;
try {
  if(args.length!==3||!['--review','--apply'].includes(mode)||!/^--expected-service=srv-[a-z0-9]+$/.test(args[1])||!/^--expected-commit=[a-f0-9]{40}$/.test(args[2])||
    process.env.RENDER_SERVICE_ID!==args[1].slice(19)||process.env.RENDER_GIT_COMMIT!==args[2].slice(18))throw Error();
  let bytes=0,body='';for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>2048)throw Error();body+=chunk.toString('utf8');}
  const parsed=z.object({sessionId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/),input:expiredCheckoutRecoveryInput}).strict().parse(JSON.parse(body));
  const env=process.env,config=readUnpaidShopperStripePreparationConfig(env);
  if(!config)throw Error();db=new PrismaClient({log:[]});
  const service=createExpiredCheckoutRecovery({db,env,provider:createExpiredCheckoutRecoveryProvider({env,config}),
    loadSession:()=>db.session.findUnique({where:{id:parsed.sessionId},select:PILOT_PREPARATION_SESSION_SELECT})});
  const result=await service.recoverExpired(parsed.input,{dryRun:mode!=='--apply'});
  console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1;
}catch{console.log(JSON.stringify({ok:false,code:'MAINTENANCE_DECLINED'}));process.exitCode=1;}
finally{await db?.$disconnect();}
