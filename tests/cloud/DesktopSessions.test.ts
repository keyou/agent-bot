import {expect, it, vi} from "vitest";
import type {IncomingMessage} from "node:http";
import {CloudStore} from "../../src/cloud/CloudStore.js";
import {opaqueToken} from "../../src/cloud/CloudTokens.js";
import {pkceChallenge} from "../../src/cloud/NativeLoginStore.js";

it("only approves the reviewed registration on successful desktop code exchange", async () => {
  const store = new CloudStore(":memory:");
  try {
    const origin = "https://cloud.example", account = store.account("issuer","user","test");
    const browser = store.createSession(account.id).token;
    const request = store.nativeLogins.create({publicKey:"{}", thumbprint:"key",profileId:"local",name:"desktop"});
    const code_verifier = opaqueToken(), revoke = vi.fn(async () => {});
    const options = {client_id:"agentbot-desktop",state:opaqueToken(),code_challenge_method:"S256",
      redirect_uri:"http://127.0.0.1:55303/desktop/callback",code_challenge:pkceChallenge(code_verifier),device_request:request.requestId};
    const result = new URL(store.desktop.authorize(origin,browser,options).redirectUri);
    const exchange = {grant_type:"authorization_code",client_id:options.client_id,code:result.searchParams.get("code"),
      code_verifier,redirect_uri:options.redirect_uri,device_request:request.requestId};
    await expect(store.desktop.exchange(origin,{...exchange,device_request:opaqueToken()},revoke)).rejects.toThrow();
    await expect(store.desktop.exchange(origin,{...exchange,device_request:undefined},revoke)).rejects.toThrow();
    expect(store.nativeLogins.get(request.requestId)?.accountId).toBeNull();
    await store.desktop.exchange(origin,exchange,revoke);
    expect(store.nativeLogins.get(request.requestId)?.accountId).toBe(account.id);
    const device = store.nativeLogins.poll(request.requestId);
    expect(device).toMatchObject({status:"authorized",device:{accountId:account.id,profileId:"local"}});
    await expect(store.desktop.exchange(origin,exchange,revoke)).rejects.toThrow();
  } finally { store.close(); }
});

it("isolates desktop grants, binds PKCE and revokes the family on replay", async () => {
  const store = new CloudStore(":memory:");
  try {
    const origin = "https://cloud.example";
    const account = store.account("issuer", "subject", "name");
    const browser = store.createSession(account.id).token;
    const code_verifier = opaqueToken(), revoke = vi.fn(async () => {});
    const options = {client_id:"agentbot-desktop", state:opaqueToken(), code_challenge_method:"S256",
      redirect_uri:"http://127.0.0.1:53019/desktop/callback", code_challenge:pkceChallenge(code_verifier)};
    const {desktop} = store;
    expect(() => desktop.authorize(origin,browser,{...options, redirect_uri:"https://example.com"})).toThrow();
    const result = new URL(desktop.authorize(origin,browser,options).redirectUri);
    expect(result.searchParams.get("state")).toBe(options.state);
    const exchange = {grant_type:"authorization_code",client_id:options.client_id,code:result.searchParams.get("code"),
      code_verifier,redirect_uri:options.redirect_uri};
    await expect(desktop.exchange(origin,{...exchange,code_verifier:opaqueToken()},revoke)).rejects.toThrow();
    const first = await desktop.exchange(origin,exchange,revoke);
    await expect(desktop.exchange(origin,exchange,revoke)).rejects.toThrow();
    const req = (token:string,headers={}) => ({headers:{authorization:"Bearer "+token,...headers}} as IncomingMessage);
    const {token,session} = desktop.authenticate(req(first.access_token),origin);
    expect(session.accountId).toBe(account.id);
    expect(store.session(token)).toBeFalsy();
    expect(() => desktop.authenticate(req(first.access_token,{cookie:"other"}),origin)).toThrow();
    expect(() => desktop.authenticate(req(first.access_token),"https://other")).toThrow();
    const refresh = {grant_type:"refresh_token",refresh_token:first.refresh_token};
    const next = await desktop.exchange(origin, refresh,revoke);
    expect(() => desktop.authenticate(req(first.access_token),origin)).toThrow();
    expect(desktop.authenticate(req(next.access_token),origin).token).toBe(token);
    await expect(desktop.exchange(origin,refresh,revoke)).rejects.toThrow();
    expect(revoke).toHaveBeenCalledWith(token, session.expiresAt, account.id);
    expect(() => desktop.authenticate(req(next.access_token),origin)).toThrow();
    expect(store.session(browser)).toBeTruthy();
  } finally { store.close(); }
});
