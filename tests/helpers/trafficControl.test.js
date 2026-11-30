/* global describe, it, expect, afterEach */
import TrafficControl from '../../src/classes/TrafficControl'

const USER_ID = '7c2a9f4e-3b1d-4e8a-9f6c-2d5b8e1a4c70'
const AVATAR_PATH = `/users/${USER_ID}/image`
const CLIENT_IP = '198.51.100.23'

let traffic

function connection ({ method = 'GET', path = '/rescues', ip = CLIENT_IP, user = undefined } = {}) {
  return { state: { user }, request: { method, path, ip } }
}

function exhaust (conn, count) {
  for (let i = 0; i < count; i += 1) {
    traffic.validateRateLimit({ connection: conn })
  }
}

function freshTraffic () {
  traffic = new TrafficControl()
  return traffic
}

afterEach(() => {
  clearTimeout(traffic?._resetTimer)
})

describe('TrafficControl.isAvatarRequest', () => {
  it('matches GET and HEAD of a user avatar', () => {
    expect(TrafficControl.isAvatarRequest({ method: 'GET', path: AVATAR_PATH })).toBe(true)
    expect(TrafficControl.isAvatarRequest({ method: 'HEAD', path: AVATAR_PATH })).toBe(true)
  })

  it('does not match avatar uploads or other user paths', () => {
    expect(TrafficControl.isAvatarRequest({ method: 'POST', path: AVATAR_PATH })).toBe(false)
    expect(TrafficControl.isAvatarRequest({ method: 'DELETE', path: AVATAR_PATH })).toBe(false)
    expect(TrafficControl.isAvatarRequest({ method: 'GET', path: `/users/${USER_ID}` })).toBe(false)
    expect(TrafficControl.isAvatarRequest({ method: 'GET', path: `/users/${USER_ID}/image/extra` })).toBe(false)
    expect(TrafficControl.isAvatarRequest(undefined)).toBe(false)
  })
})

describe('TrafficControl avatar allowance', () => {
  it('does not count avatar requests against the API limit', () => {
    freshTraffic()
    exhaust(connection({ path: AVATAR_PATH }), 500)

    const api = traffic.validateRateLimit({ connection: connection(), increase: false })
    expect(api.exceeded).toBe(false)
    expect(api.remaining).toBe(360)
  })

  it('serves avatars after the API limit is used up', () => {
    freshTraffic()
    exhaust(connection(), 360)
    expect(traffic.validateRateLimit({ connection: connection() }).exceeded).toBe(true)

    const avatar = traffic.validateRateLimit({ connection: connection({ path: AVATAR_PATH }) })
    expect(avatar.exceeded).toBe(false)
    expect(avatar.total).toBe(3600)
  })

  it('still limits avatar requests per address', () => {
    freshTraffic()
    exhaust(connection({ path: AVATAR_PATH }), 3600)

    expect(traffic.validateRateLimit({ connection: connection({ path: AVATAR_PATH }) }).exceeded).toBe(true)
    const otherAddress = connection({ path: AVATAR_PATH, ip: '203.0.113.9' })
    expect(traffic.validateRateLimit({ connection: otherAddress }).exceeded).toBe(false)
  })

  it('counts an authenticated user separately from their address', () => {
    freshTraffic()
    const user = { id: USER_ID, groups: [] }
    exhaust(connection({ path: AVATAR_PATH }), 3600)

    const signedIn = traffic.validateRateLimit({ connection: connection({ path: AVATAR_PATH, user }) })
    expect(signedIn.exceeded).toBe(false)
  })
})
