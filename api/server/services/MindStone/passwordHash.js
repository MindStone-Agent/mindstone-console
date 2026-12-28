/**
 * The bcrypt cost (rounds) every password the Console stores is hashed at: registration, an account an
 * Admin makes, a temporary password, a reset, a change, and the reset script (console #357). Sign-in's
 * stand-in compare is made at it too, so a sign-in refused before any stored hash is compared does the
 * same work as a wrong password, whatever this is set to.
 */
const PASSWORD_HASH_ROUNDS = 10;

module.exports = { PASSWORD_HASH_ROUNDS };
