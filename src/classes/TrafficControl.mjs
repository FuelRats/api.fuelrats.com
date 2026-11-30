
const hourTimer = 60 * 60 * 1000

const allowedUnauthenticatedRequestCount = 360
const allowedAuthenticatedRequestCount = 3600
// Pages such as the leaderboard load dozens of avatars at once, so avatar requests draw on their own allowance
// instead of the API rate limit. They still have one, since every size and format can trigger an image conversion.
const allowedAvatarRequestCount = 3600
const avatarPathPattern = /^\/users\/[^/]+\/image$/u
const avatarMethods = new Set(['GET', 'HEAD'])


/**
 * Class for managing the rate of traffic from IP addresses and users
 * @class
 */
class TrafficControl {

  /**
   * Create a new instance of a Traffic Controller with fresh hash tables and reset clock
   */
  constructor () {
    this.reset()
  }

  /**
   *
   * @param {object} arg function arguments object
   * @param {Context} arg.connection A websocket client or Express.js request object
   * @param {boolean} arg.increase Whether this validation should also increase the request count by 1
   * @returns {object} An object containing whether the rate limit is exceeded, how many requests are left,
   * and the total requests
   */
  validateRateLimit ({ connection, increase = true }) {
    let entity
    if (TrafficControl.isAvatarRequest(connection.request)) {
      entity = this.retrieveAvatarEntity({ user: connection.state.user, remoteAddress: connection.request.ip })
    } else if (connection.state.user) {
      entity = this.retrieveAuthenticatedEntity({ user: connection.state.user })
    } else {
      entity = this.retrieveUnauthenticatedEntity({ remoteAddress: connection.request.ip })
    }

    const valid = entity.remainingRequests > 0
    if (valid && increase) {
      entity.count += 1
    }
    return {
      exceeded: !valid,
      remaining: entity.remainingRequests,
      total: entity.totalRequests,
      reset: this.nextResetDate,
    }
  }

  /**
   * Retrieve an authenticated entity with the number of requests made by this user, or create one
   * @param {User} user - The user associated with this request
   * @returns {object} An instance of AuthenticatedUserEntity
   */
  retrieveAuthenticatedEntity ({ user }) {
    let entity = this.authenticatedRequests[user.id]
    if (!entity) {
      entity = new AuthenticatedUserEntity({ user })
      this.authenticatedRequests[user.id] = entity
    }
    return entity
  }

  /**
   * Whether a request fetches a user avatar, which is counted separately from the API rate limit
   * @param {object} [request] the request object of a request context
   * @returns {boolean} true for a GET or HEAD of /users/:id/image
   */
  static isAvatarRequest (request) {
    return avatarMethods.has(request?.method) && avatarPathPattern.test(request?.path ?? '')
  }

  /**
   * Retrieve the avatar request entity for a user, or for an IP address when unauthenticated, or create one
   * @param {object} arg function arguments object
   * @param {User} [arg.user] the authenticated user, if any
   * @param {string} arg.remoteAddress the remote address of the request
   * @returns {object} an instance of AvatarEntity
   */
  retrieveAvatarEntity ({ user, remoteAddress }) {
    const key = user ? `user:${user.id}` : `ip:${remoteAddress}`
    let entity = this.avatarRequests[key]
    if (!entity) {
      entity = new AvatarEntity()
      this.avatarRequests[key] = entity
    }
    return entity
  }

  /**
   * Retrieve an unauthenticated entity with the number of requests made by this IP address, or create one
   * @param {string} remoteAddress - The remote address associated with this request
   * @returns {object} an instance of RemoteAddressEntity
   */
  retrieveUnauthenticatedEntity ({ remoteAddress }) {
    let entity = this.unauthenticatedRequests[remoteAddress]
    if (!entity) {
      entity = new RemoteAddressEntity({ remoteAddress })
      this.unauthenticatedRequests[remoteAddress] = entity
    }
    return entity
  }

  /**
   * Get the next time all rate limits will be reset (The next full hour)
   * @returns {Date} A date object containing the next time all rate limits will be reset
   */
  get nextResetDate () {
    return new Date(Math.ceil(new Date().getTime() / hourTimer) * hourTimer)
  }

  /**
   * Get the remaining milliseconds until the next time all rate limits will be reset (the next full hour)
   * @returns {number} A number with the number of milliseconds until the next rate limit reset
   * @private
   */
  get remainingTimeToNextResetDate () {
    return this.nextResetDate.getTime() - new Date().getTime()
  }

  /**
   * Reset all rate limits
   * @private
   */
  reset () {
    this.authenticatedRequests = {}
    this.unauthenticatedRequests = {}
    this.avatarRequests = {}
    this._resetTimer = setTimeout(this.reset.bind(this), this.remainingTimeToNextResetDate)
  }
}

/**
 * Base class representing a request traffic entity
 * @class
 */
class TrafficEntity {
  /**
   * Get the number of requests made by this entity during the rate limit period
   * @returns {number} number of requests made by this entity during the rate limit period
   */
  get count () {
    return this.requestCount
  }

  /**
   * Set the number of requests made by this entity during the rate limit period
   * @param {number} count The number of requests made by this entity during the rate limit period
   */
  set count (count) {
    this.requestCount = count
  }
}

/**
 * Class representing an authenticated user containing their requests the last clock hour
 * @class
 */
class AuthenticatedUserEntity extends TrafficEntity {
  #user = undefined

  /**
   * Create an entity representing the traffic made by a specific authenticated user
   * @param {object} arg function arguments object
   * @param {User} arg.user - The user object of the authenticated user this traffic belongs to
   * @param {number} arg.initialCount Optional parameter containing the number of requests this entity should start with
   */
  constructor ({ user, initialCount = 0 }) {
    super()
    this.#user = user
    this.requestCount = initialCount
  }


  /**
   * Get the highest available rate limit for this user
   * @returns {number|undefined} highest available rate limit
   */
  get userRateLimit () {
    const user = this.#user
    return user.groups.reduce((acc, group) => {
      let rateLimit = acc
      if (group.rateLimit) {
        if (!rateLimit || group.rateLimit > rateLimit) {
          rateLimit = group.rateLimit
        }
      }
      return rateLimit
    }, allowedAuthenticatedRequestCount)
  }

  /**
   * Get the number of remaining requests this entity has in this period
   * @returns {number} the number of remaining requests this entity has in this period
   */
  get remainingRequests () {
    return this.totalRequests - this.requestCount
  }

  /**
   * Get the total number of requests allowed by this entity
   * @returns {number} total number of requests
   */
  get totalRequests () {
    return this.userRateLimit
  }
}

/**
 * Class representing an unauthenticated remote address containing their requests the last clock hour
 */
class RemoteAddressEntity extends TrafficEntity {
  /**
   * Create an entity representing the traffic made by a specific unauthenticated remote address
   * @param {object} arg function arguments object
   * @param {string} arg.remoteAddress The remote address this traffic belongs to
   * @param {number} [arg.initialCount] Optional parameter containing the number of requests this entity should start
   */
  constructor ({ initialCount = 0 } = {}) {
    super()
    this.requestCount = initialCount
  }

  /**
   * Get the number of remaining requests this entity has in this period
   * @returns {number} the number of remaining requests this entity has in this period
   */
  get remainingRequests () {
    return allowedUnauthenticatedRequestCount - this.requestCount
  }

  /**
   * Get the total number of requests
   * @returns {number} total number of requests
   */
  get totalRequests () {
    return allowedUnauthenticatedRequestCount
  }
}

/**
 * Class representing the avatar requests of a user or remote address in the last clock hour
 * @class
 */
class AvatarEntity extends TrafficEntity {
  /**
   * Create an entity representing the avatar requests made by a user or remote address
   */
  constructor () {
    super()
    this.requestCount = 0
  }

  /**
   * Get the number of remaining avatar requests this entity has in this period
   * @returns {number} the number of remaining requests this entity has in this period
   */
  get remainingRequests () {
    return allowedAvatarRequestCount - this.requestCount
  }

  /**
   * Get the total number of avatar requests allowed per period
   * @returns {number} total number of requests
   */
  get totalRequests () {
    return allowedAvatarRequestCount
  }
}

export default TrafficControl
