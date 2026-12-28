const path = require('path');
const bcrypt = require('bcryptjs');
const readline = require('readline');
const mongoose = require('mongoose');
const { User } = require('@librechat/data-schemas').createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { isLocalAccount } = require('@librechat/api');
const { PASSWORD_HASH_ROUNDS } = require('~/server/services/MindStone/passwordHash');
const { askSilentQuestion } = require('./helpers');
const connect = require('./connect');

const question = (query) => {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) =>
    rl.question(query, (answer) => {
      rl.close();
      resolve(answer);
    }),
  );
};

/**
 * Finds the account a password would be set on. An account that signs in with single sign-on is
 * refused: a password stored on it would never be used.
 * @param {string} email
 * @returns {Promise<{ user: object } | { error: string }>}
 */
const findLocalAccount = async (email) => {
  const user = await User.findOne({ email });
  if (!user) {
    return { error: 'User not found!' };
  }
  if (!isLocalAccount(user)) {
    return {
      error: `This account signs in with single sign-on (${user.provider}), so a password set here would not be used. Nothing was changed.`,
    };
  }
  return { user };
};

/**
 * Sets the password of a local account, ends its sessions, and records the credential change, so
 * a reset link issued before it is refused.
 * @param {string} email
 * @param {string} newPassword
 * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
 */
const setLocalPassword = async (email, newPassword) => {
  const found = await findLocalAccount(email);
  if (found.error) {
    return { ok: false, error: found.error };
  }
  const salt = await bcrypt.genSalt(PASSWORD_HASH_ROUNDS);
  const hashedPassword = await bcrypt.hash(newPassword, salt);
  await User.updateOne(
    { _id: found.user._id },
    {
      password: hashedPassword,
      passwordVersion: Date.now(), // Invalidate old sessions
      credentialsChangedAt: new Date(),
    },
  );
  return { ok: true };
};

const resetPassword = async () => {
  try {
    await connect();

    const email = await question('Enter user email: ');
    const found = await findLocalAccount(email);

    if (found.error) {
      console.error(found.error);
      process.exit(1);
    }

    let validPassword = false;
    let newPassword;

    while (!validPassword) {
      newPassword = await askSilentQuestion('Enter new password: ');
      if (newPassword.length < 8) {
        console.log('Password must be at least 8 characters! Please try again.');
        continue;
      }

      const confirmPassword = await askSilentQuestion('Confirm new password: ');
      if (newPassword !== confirmPassword) {
        console.log('Passwords do not match! Please try again.');
        continue;
      }

      validPassword = true;
    }

    const result = await setLocalPassword(email, newPassword);
    if (!result.ok) {
      console.error(result.error);
      process.exit(1);
    }

    console.log('Password successfully reset!');
    process.exit(0);
  } catch (err) {
    console.error('Error resetting password:', err);
    process.exit(1);
  }
};

if (require.main === module) {
  resetPassword();
}

module.exports = { findLocalAccount, setLocalPassword };
