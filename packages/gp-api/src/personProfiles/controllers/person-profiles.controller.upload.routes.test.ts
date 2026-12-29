import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'

const service = useTestService()

const PERSON_ID = '33333333-3333-4333-8333-333333333333'
const UPLOAD = '/v1/person-profiles/mine/upload-image'
const CAP_BYTES = 4_000_000
const UPLOADED_URL = 'https://assets.goodparty.org/person-profiles/x.png'

const createOwnProfile = async () => {
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { personId: PERSON_ID },
  })
  const res = await service.client.post('/v1/person-profiles', {
    displayName: 'Jane Rivera',
  })
  expect(res.status).toBe(201)
}

const spies: MockInstance[] = []

const mockS3 = () => {
  const s3 = service.app.get(S3Service)
  const buildKey = vi
    .spyOn(s3, 'buildKey')
    .mockImplementation(
      (folder?: string, fileName?: string) => `${folder}/${fileName}`,
    )
  const uploadFile = vi.spyOn(s3, 'uploadFile').mockResolvedValue(UPLOADED_URL)
  spies.push(buildKey, uploadFile)
  return { uploadFile }
}

const postImage = async (bytes: number) => {
  const form = new FormData()
  form.append(
    'file',
    new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
    'avatar.png',
  )
  return service.client.post(UPLOAD, form)
}

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})

describe('POST /v1/person-profiles/mine/upload-image size cap', () => {
  it('accepts a file at the 4 MB cap', async () => {
    await createOwnProfile()
    const s3 = mockS3()

    const res = await postImage(CAP_BYTES)

    expect(res.status).toBe(201)
    expect(res.data.avatarUrl).toBe(UPLOADED_URL)
    expect(s3.uploadFile).toHaveBeenCalledOnce()
  })

  it('rejects a file over the 4 MB cap before uploading', async () => {
    await createOwnProfile()
    const s3 = mockS3()

    const res = await postImage(CAP_BYTES + 1)

    expect(res.status).toBe(413)
    expect(s3.uploadFile).not.toHaveBeenCalled()
    const profile = await service.prisma.personProfile.findUniqueOrThrow({
      where: { userId: service.user.id },
    })
    expect(profile.avatarUrl).toBeNull()
  })
})
