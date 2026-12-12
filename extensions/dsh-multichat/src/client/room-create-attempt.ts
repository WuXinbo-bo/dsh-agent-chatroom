/** Retain one key per distinct form submission across transport retries. */
export function roomCreateAttempts(newId=()=>crypto.randomUUID()) {
  const keys = new Map<string,string>();
  return {
    forBody(body:unknown) {
      const signature=JSON.stringify(body);
      const existing=keys.get(signature);
      if(existing)return existing;
      const key=newId();
      keys.set(signature,key);
      return key;
    },
    clear(){keys.clear();},
  };
}
