# Key lifecycle

| Key | Suite | Where | Encrypted at rest | Lifetime |
|---|---|---|---|---|
| recovery | SLH-DSA-SHA2-192s | offline, outside the identity directory (enforced) | yes | until used once |
| identity-admin | composite | owner machine, `revisions/<n>/owner/` | yes | rotate yearly or on suspicion |
| author | composite | owner machine | yes | rotate yearly or on suspicion |
| node | composite | node, `revisions/<n>/server/` | yes; the passphrase comes from a file given to the process | rotate every 90 days or on suspicion |
| TLS certificate key | what the CA accepts | node or proxy | operator's choice | operator's choice |

Rotation periods are recommendations. The protocol does not enforce them.

There are no data-encryption keys. The project stores no confidential user data: worlds, logs and descriptors are public, arrive tokens live in memory for seconds, and the pin store holds public values.

## Operations

Owner, node and recovery keys have separate passphrases; the node passphrase must differ from the others. They come from files, so they do not appear in the process list or shell history. `node scripts/identity.mjs` prints every option.

| Event | Command | Needs | Clients |
|---|---|---|---|
| Create | `identity.mjs init` | – | ship the exported pin |
| Planned rotation | `identity.mjs rotate` | admin key | follow by themselves |
| Theft of a node or author key | `identity.mjs rotate` | admin key | follow at the next contact |
| Theft or loss of the admin key | `identity.mjs recover` | recovery key | Node verifiers follow; browsers need a new anchor |
| Break of the composite suite | new policy, then `identity.mjs recover` | recovery key | need the new policy |
| Loss or theft of the recovery key | new identity history with a higher `epoch` | operator's decision | need a new anchor |
| World changed | `identity.mjs publish` | all three keys: author to sign, admin and node to check and copy the state | nothing |

Restart the node after each of these. It reads its state once.

## Creation

Keys come from the operating system's random generator through OpenSSL. The two parts of a composite key are generated separately and never reused in another key. Before a key is published, it signs and verifies a random message. The recovery key file is read back and tested before the identity commits to it.

## Storage

- Files have mode 0600, directories 0700. Symbolic links and files that others can read are refused.
- The envelope authenticates its purpose, algorithm, identity and KDF cost, so none of them can be edited.
- A key without a passphrase is accepted only for a `.example` identity.
- JavaScript cannot reliably erase memory. Key bytes may remain in the memory of a running process.

## Destruction

After a switch, private keys of earlier revisions are deleted. This is file deletion, not secure erasure: SSDs, snapshots and backups may keep copies. Public history is kept.

## Crash safety

`packages/crypto/test/crash.test.mjs` kills the process with SIGKILL at five points of a rotation. Afterwards the state is the old or the new one, it verifies, and the next rotation works.
