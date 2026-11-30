use clap::{Args, Subcommand};

#[derive(Debug, Args)]
pub struct PromptArgs {
    /// Legacy positional spelling retained for 0.4.35 command compatibility.
    #[arg(value_name = "ACTOR_ID")]
    pub legacy_actor_id: Option<String>,
    /// Agent ID within the Group.
    #[arg(long = "actor-id")]
    pub actor_id: Option<String>,
    /// Target Group ID; omit to use the current Group.
    #[arg(long = "group")]
    pub group_id: Option<String>,
}

#[derive(Debug, Args)]
pub struct ImArgs {
    #[command(subcommand)]
    pub action: ImAction,
}

#[derive(Debug, Subcommand)]
pub enum ImAction {
    /// Configure an IM bridge for the Group.
    Set(Box<ImSetArgs>),
    /// Remove the IM bridge configuration.
    Unset {
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// Show the IM bridge configuration.
    Config {
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// Start the Group IM bridge.
    Start {
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// Stop the Group IM bridge.
    Stop {
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// Show the IM bridge status.
    Status {
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// Approve a pending IM chat binding.
    Bind {
        /// Pending IM binding key.
        #[arg(long)]
        key: String,
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// List pending IM chat bindings.
    Pending {
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// List authorized IM chats.
    Authorized {
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// Reject a pending IM chat binding.
    Reject {
        /// Pending IM binding key.
        #[arg(long)]
        key: String,
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// Revoke an authorized IM chat or thread.
    Revoke {
        /// IM chat ID to revoke.
        #[arg(long)]
        chat_id: String,
        /// IM thread ID within the chat.
        #[arg(long, default_value = "0")]
        thread_id: String,
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
    },
    /// Show the IM bridge logs.
    Logs {
        /// Target Group ID; omit to use the current Group.
        #[arg(long = "group")]
        group_id: Option<String>,
        /// Number of recent log lines to show.
        #[arg(short = 'n', long, default_value_t = 50)]
        lines: usize,
        /// Keep following new entries until interrupted.
        #[arg(short = 'f', long)]
        follow: bool,
    },
}

#[derive(Debug, Args)]
pub struct ImSetArgs {
    /// IM platform to configure.
    pub platform: String,
    /// Target Group ID; omit to use the current Group.
    #[arg(long = "group")]
    pub group_id: Option<String>,
    /// Name of the environment variable holding the platform token.
    #[arg(long)]
    pub token_env: Option<String>,
    /// Name of the environment variable holding the bot token.
    #[arg(long)]
    pub bot_token_env: Option<String>,
    /// Name of the environment variable holding the application token.
    #[arg(long)]
    pub app_token_env: Option<String>,
    /// Name of the environment variable holding the application key.
    #[arg(long)]
    pub app_key_env: Option<String>,
    /// Name of the environment variable holding the application secret.
    #[arg(long)]
    pub app_secret_env: Option<String>,
    /// Platform API domain.
    #[arg(long)]
    pub domain: Option<String>,
    /// Mattermost server URL.
    #[arg(long)]
    pub mattermost_url: Option<String>,
    /// Name of the environment variable holding the DingTalk robot code.
    #[arg(long)]
    pub robot_code_env: Option<String>,
    /// DingTalk robot code.
    #[arg(long)]
    pub robot_code: Option<String>,
    /// WeCom bot ID.
    #[arg(long)]
    pub wecom_bot_id: Option<String>,
    /// WeCom bot secret.
    #[arg(long)]
    pub wecom_secret: Option<String>,
    /// Weixin account ID.
    #[arg(long)]
    pub weixin_account_id: Option<String>,
    /// Platform access token.
    #[arg(long)]
    pub token: Option<String>,
}
