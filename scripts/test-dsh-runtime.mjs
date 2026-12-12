import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
// Exercise the exact installed Host runtime without another copy of its peer graph.
const installed=createRequire(new URL('../app/package.json',import.meta.url));
registerHooks({resolve(specifier,context,next){
  try{return next(specifier,context);}catch(error){
    if(!specifier.startsWith('@deepseek-ai/')||error.code!=='ERR_MODULE_NOT_FOUND')throw error;
    return {url:pathToFileURL(installed.resolve(specifier)).href,shortCircuit:true};
  }
}});
