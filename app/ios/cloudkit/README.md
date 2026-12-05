# CloudKit schema

Bahnsparer uses the private CloudKit container `iCloud.de.bahnsparer.app`.
The schema is deliberately small: every sync record stores one encrypted JSON
envelope, while the record ID remains queryable for the initial full pull.

The CloudKit management token belongs in the macOS Keychain:

```bash
xcrun cktool save-token --type management --method keychain
```

After the container exists and is associated with `de.bahnsparer.app`, apply
the versioned schema to Development from `app/`:

```bash
npm run cloudkit:schema:apply-development
```

Apple supports importing schema files only into Development. Promote reviewed
changes with **Deploy Schema Changes** in CloudKit Console, then verify the
result without inspecting user data:

```bash
npm run cloudkit:schema:verify-production
```

Do not use `cktool reset-schema`: it deletes every record in Development. Do
not add an index to `envelope`; CloudKit encrypted fields cannot be indexed.
