//! Studio shows what a running [Laravel for Rust](https://laravel.com/rust) application did:
//! every request with its queries, each error with its source line, the mail it sent, its queued
//! jobs, and its durable workflow runs. It answers a developer in the browser, and a coding agent
//! in Markdown and over MCP.
//!
//! Add the provider in `src/app.rs`, run the application, and open `/studio`:
//!
//! ```no_run
//! use laravel::Application;
//! use laravel_rust_studio::StudioServiceProvider;
//!
//! Application::configure().with_providers(|providers| {
//!     providers.add(StudioServiceProvider::new());
//! });
//! ```
//!
//! Laravel already traces its requests, queries, cache operations, jobs, and workflow steps.
//! Studio listens to that with a [`StudioLayer`], so an application needs no instrumentation of
//! its own. What it hears goes into a [`StudioStore`], which each process shares with the others
//! through files in `storage/studio`. A queue worker's traces and mail therefore show up in the
//! web server's Studio.
//!
//! Studio answers in the `local` and `testing` environments. Elsewhere it responds `403` and
//! captures nothing, until [`StudioServiceProvider::authorize`] says who may see it.
//!
//! # For coding agents
//!
//! | | |
//! | --- | --- |
//! | `GET /studio/api/agent/diagnose?format=markdown` | What's wrong, with the source line of each problem |
//! | `GET /studio/api/agent/last-request?format=markdown` | What the latest request did, as a tree of its spans |
//! | `GET /studio/api/agent/wait?for=mail` | Waits for a job, a workflow, or a message instead of sleeping |
//! | `POST /studio/mcp` | The same as MCP tools |
//! | `GET /studio/llms.txt` | Every endpoint |
//!
//! The `studio:skill` command writes a skill that teaches an agent all of this.
//!
//! # Features
//!
//! | Feature | Enables |
//! | --- | --- |
//! | `database` (default) | The workflow and queue tables, and each query's bindings and source line. An application without a database turns it off |
//! | `database-sqlite` | Building Studio on its own, outside an application, which chooses the database driver |
//! | `database-postgres`, `database-mysql` | Running Studio's own tests against those databases |

pub mod agent;
pub mod config;
pub mod docs;
pub mod http;
pub mod layer;
pub mod markdown;
pub mod mcp;
pub mod provider;
pub mod queues;
pub mod store;
pub mod types;
pub mod workflows;

mod hooks;
mod journal;

pub use crate::config::{AuthorizeFn, StudioConfig, StudioGate};
pub use crate::layer::StudioLayer;
pub use crate::provider::StudioServiceProvider;
pub use crate::store::{ProcessInfo, QueryFilter, StudioStore, TraceFilter};
