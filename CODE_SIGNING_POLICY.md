# Code signing policy

*Deutsch: Diese Richtlinie legt fest, welche Dateien von OpenNull signiert werden, wer Änderungen und Signaturen
freigibt und welche Daten das Programm überträgt. Sie ist auf Englisch, weil die Signaturstelle sie prüft.*

## Status

Signing of the Windows releases with a certificate of the SignPath Foundation is **planned; no application has been submitted yet**.
All releases published so far (up to and including 0.2.0-dev) are **unsigned**; Windows SmartScreen warns about them.
If the application is accepted, signed releases will carry this notice:

> Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)

## What is signed

- Only the Windows installer (`OpenNull-<version>-x64-setup.exe`) and the portable package
  (`OpenNull-<version>-x64-portable.exe`) of OpenNull, and the executables they contain.
- Only files built by the GitHub Actions workflow [`.github/workflows/ci.yml`](.github/workflows/ci.yml) from a commit
  of this public repository, after the type check, the unit, integration, security and end-to-end tests have passed.
  Files built on a developer's own computer are never signed.
- Third-party components keep the signatures of their publishers; nothing from another project is signed with this
  certificate.

## Team roles

| Role | Members |
| --- | --- |
| Committers and reviewers | [4inzOoalGown](https://github.com/4inzOoalGown) |
| Approvers (release a signing request) | [4inzOoalGown](https://github.com/4inzOoalGown) |

Every member of these roles uses multi-factor authentication for GitHub and for SignPath.
Development is assisted by an AI coding assistant. It works through the maintainer's account; every change is
reviewed and committed by the maintainer, and only the maintainer approves a signing request.

## Privacy policy

OpenNull is a web browser: it connects to the web sites its user opens. Apart from that, it makes only the connections
listed in [docs/PRIVACY.md](docs/PRIVACY.md), each of which can be switched off:

- downloading the filter lists from their publishers (on first start, then when a list is older than the update
  interval; switch: *Settings › Filter lists › update automatically*), together with the scriptlet library,
- custom filter lists at addresses the user entered,
- search suggestions from the chosen search engine, only if the user switches them on (off by default),
- SponsorBlock segment data, only if the user switches SponsorBlock on (off by default),
- the update check against the public GitHub release list, **only when the user presses the button**,
- OpenNull Onion (optional): the bundled Tor program connects to the Tor network **only when the user opens an Onion
  window or presses *Connect***; the connection check against check.torproject.org runs through Tor and only on a
  button press ([docs/ONION.md](docs/ONION.md)).

These connections use a separate session without cookies.

No telemetry, usage statistics, crash reports or identifiers are sent to the OpenNull project or to anyone else.

## Licence

OpenNull is free software under the GNU General Public License, version 3 or later ([LICENSE](LICENSE)).
Components of other projects and their licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
