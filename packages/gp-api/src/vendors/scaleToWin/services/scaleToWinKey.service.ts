import { Injectable } from '@nestjs/common'
import {
  TestKeyResponse,
  TestKeyResponseSchema,
} from '../schemas/scaleToWinKey.schema'
import { ScaleToWinHttpService } from './scaleToWinHttp.service'

const TEST_KEY_PATH = '/test-key'

@Injectable()
export class ScaleToWinKeyService {
  constructor(private readonly http: ScaleToWinHttpService) {}

  get hasKeys(): boolean {
    return this.http.hasKeys
  }

  // The API key's id and scopes. HIGH rate tier, so it does not spend the
  // 60 a minute the campaign calls share.
  async testKey(): Promise<TestKeyResponse> {
    return this.http.parse(
      TestKeyResponseSchema,
      await this.http.get(TEST_KEY_PATH, TEST_KEY_PATH),
      TEST_KEY_PATH,
    )
  }
}
