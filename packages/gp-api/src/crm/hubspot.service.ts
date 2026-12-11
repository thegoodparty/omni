import { Injectable } from '@nestjs/common'
import { Client } from '@hubspot/api-client'
import { Agent, AgentOptions } from 'https'
import { Socket } from 'net'
import { Duplex } from 'stream'
import {
  MockApi,
  MockBaseDiscovery,
  MockBatchApi,
  MockHubspotClient,
} from './crm.types'

const { HUBSPOT_TOKEN } = process.env

// HubSpot calls had no deadline at all, so one stalled outbound write held a
// candidate's campaign save open for 305s (ENG-11842). The SDK's fetch layer
// (its bundled node-fetch 2.7) takes no timeout and no abort signal, and an
// Agent `timeout` only marks the socket idle — node-fetch never listens for
// it, so the request still hangs. Destroying the socket on that idle timeout
// is what turns the mark into a rejected call.
const REQUEST_TIMEOUT_MS = 15_000

class DeadlineAgent extends Agent {
  override createConnection(
    options: AgentOptions,
    callback?: (err: Error | null, socket: Duplex) => void,
  ) {
    const socket = super.createConnection(options, callback)
    if (socket instanceof Socket) {
      socket.setTimeout(REQUEST_TIMEOUT_MS, () =>
        socket.destroy(
          new Error(`HubSpot request exceeded ${REQUEST_TIMEOUT_MS}ms`),
        ),
      )
    }
    return socket
  }
}

@Injectable()
export class HubspotService {
  private readonly _client: Client

  constructor() {
    this._client = new Client({
      accessToken: HUBSPOT_TOKEN,
      // The SDK's bundled node-fetch 2.7 misreads a reused keep-alive socket
      // on Node 22.23 as a "Premature close" and fails every chunked
      // response (batch reads, owner pages). A fresh socket per call avoids
      // it until the SDK moves off node-fetch. Whether that defect still
      // reproduces on the Node 24 this repo pins is untested; every call pays
      // a new handshake while it stays (ENG-11842).
      httpAgent: new DeadlineAgent({ keepAlive: false }),
    })
  }

  private isTokenAvailable(): boolean {
    return !!HUBSPOT_TOKEN
  }

  // False off-prod where HUBSPOT_TOKEN is unset and `client` is a no-op mock,
  // so callers can skip writes (and their failure alerts) instead of treating
  // the mock's undefined return as a real HubSpot failure.
  get isConfigured(): boolean {
    return this.isTokenAvailable()
  }

  get client(): Client {
    return this.isTokenAvailable()
      ? this._client
      : // Incompatible types require double assertion — no shared base type exists
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        (this.createMockClient() as unknown as Client)
  }

  private createMockClient(): MockHubspotClient {
    const mockResponse = () => Promise.resolve(undefined)
    const mockApi: MockApi = {
      getById: mockResponse,
      create: mockResponse,
      update: mockResponse,
      doSearch: mockResponse,
    }
    const mockBatchApi: MockBatchApi = {
      create: mockResponse,
      update: mockResponse,
    }

    const mockBaseDiscovery: MockBaseDiscovery = {
      config: { accessToken: null },
    }

    return {
      config: { accessToken: null },
      crm: {
        companies: {
          basicApi: mockApi,
          batchApi: mockBatchApi,
        },
        contacts: {
          basicApi: mockApi,
          searchApi: mockApi,
        },
        owners: {
          ownersApi: mockApi,
        },
        associations: {
          v4: {
            batchApi: mockBatchApi,
          },
        },
      },
      automation: {
        ...mockBaseDiscovery,
        actions: mockBaseDiscovery,
      },
      cms: {
        ...mockBaseDiscovery,
        auditLogs: mockBaseDiscovery,
        blogs: mockBaseDiscovery,
        domains: mockBaseDiscovery,
        hubdb: mockBaseDiscovery,
        pages: mockBaseDiscovery,
        performance: mockBaseDiscovery,
        siteSearch: mockBaseDiscovery,
        sourceCode: mockBaseDiscovery,
        urlRedirects: mockBaseDiscovery,
      },
      communicationPreferences: mockBaseDiscovery,
      conversations: mockBaseDiscovery,
      events: mockBaseDiscovery,
      files: mockBaseDiscovery,
      marketing: mockBaseDiscovery,
      oauth: mockBaseDiscovery,
      settings: mockBaseDiscovery,
      webhooks: mockBaseDiscovery,
      init: () => undefined,
      setAccessToken: () => undefined,
      setApiKey: () => undefined,
      setDeveloperApiKey: () => undefined,
      // HubSpot SDK types are loosely typed — properties bag is Record<string, string>
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      apiRequest: () => Promise.resolve({} as Response),
    }
  }
}
