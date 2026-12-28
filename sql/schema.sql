-- Smart Home Demo. Run against the selected MySQL 8 database (InnoDB, utf8mb4).
-- DATETIME(3) columns store UTC values.

CREATE TABLE IF NOT EXISTS user_account (
	username VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	display_name VARCHAR(120) NOT NULL,
	`role` VARCHAR(16) NOT NULL,
	password_hash VARCHAR(256) NOT NULL,
	is_active BOOL NOT NULL,
	created_at DATETIME(3) NOT NULL,
	PRIMARY KEY (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS user_session (
	token_hash VARCHAR(64) NOT NULL,
	username VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	`role` VARCHAR(16) NOT NULL,
	created_at DATETIME(3) NOT NULL,
	expires_at DATETIME(3) NOT NULL,
	revoked BOOL NOT NULL DEFAULT 0,
	PRIMARY KEY (token_hash),
	FOREIGN KEY(username) REFERENCES user_account (username) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS system_log (
	id INTEGER NOT NULL AUTO_INCREMENT,
	created_at DATETIME(3) NOT NULL,
	category VARCHAR(24) NOT NULL,
	level VARCHAR(12) NOT NULL,
	actor VARCHAR(96) NOT NULL,
	`role` VARCHAR(16) NOT NULL,
	action VARCHAR(64) NOT NULL,
	target VARCHAR(120) NOT NULL,
	detail VARCHAR(512) NOT NULL,
	status VARCHAR(16) NOT NULL,
	PRIMARY KEY (id),
	KEY ix_system_log_created_at (created_at),
	KEY ix_system_log_category (category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS demo_context (
	id INTEGER NOT NULL,
	preset VARCHAR(8) NOT NULL,
	season VARCHAR(16) NOT NULL,
	outdoor_temp DOUBLE NOT NULL,
	sensors JSON NOT NULL,
	PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS device_type (
	type_code VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	display_name VARCHAR(120) NOT NULL,
	category VARCHAR(64) NOT NULL,
	icon_url VARCHAR(512),
	model_url VARCHAR(512),
	default_w_cm DOUBLE NOT NULL,
	default_h_cm DOUBLE NOT NULL,
	PRIMARY KEY (type_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS env_log (
	id INTEGER NOT NULL AUTO_INCREMENT,
	rule_id INTEGER NOT NULL,
	revision INTEGER NOT NULL,
	room_id INTEGER,
	logged_at DATETIME(3) NOT NULL,
	decision JSON NOT NULL,
	PRIMARY KEY (id),
	KEY ix_env_log_rule_id (rule_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS floor_plan (
	id INTEGER NOT NULL AUTO_INCREMENT,
	name VARCHAR(120) NOT NULL,
	plan_revision INTEGER NOT NULL,
	width_cm INTEGER NOT NULL,
	height_cm INTEGER NOT NULL,
	edit_grid_cm INTEGER NOT NULL,
	robot_grid_cm INTEGER NOT NULL,
	walls_and_openings_json JSON NOT NULL,
	dock_pose_json JSON,
	PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS state_event (
	seq BIGINT NOT NULL,
	type VARCHAR(16) NOT NULL,
	ts DATETIME(3) NOT NULL,
	entity_id VARCHAR(96) NOT NULL,
	payload JSON NOT NULL,
	PRIMARY KEY (seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS stream_head (
	id INTEGER NOT NULL,
	seq BIGINT NOT NULL,
	replay_floor BIGINT NOT NULL,
	PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS capability_spec (
	id INTEGER NOT NULL AUTO_INCREMENT,
	type_code VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	cap_key VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	data_type VARCHAR(16) NOT NULL,
	range_or_enum JSON,
	default_value JSON NOT NULL,
	unit VARCHAR(24),
	writable BOOL NOT NULL,
	PRIMARY KEY (id),
	UNIQUE (type_code, cap_key),
	FOREIGN KEY(type_code) REFERENCES device_type (type_code) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS room (
	id INTEGER NOT NULL AUTO_INCREMENT,
	floor_plan_id INTEGER NOT NULL,
	name VARCHAR(120) NOT NULL,
	polygon_json JSON NOT NULL,
	is_public BOOL NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(floor_plan_id) REFERENCES floor_plan (id),
	KEY ix_room_floor_plan_id (floor_plan_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS env_sample (
	id INTEGER NOT NULL AUTO_INCREMENT,
	sensor_id VARCHAR(96) NOT NULL,
	room_id INTEGER NOT NULL,
	metric VARCHAR(16) NOT NULL,
	value JSON NOT NULL,
	unit VARCHAR(12),
	quality VARCHAR(8) NOT NULL,
	sampled_at DATETIME(3) NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(room_id) REFERENCES room (id) ON DELETE CASCADE,
	KEY ix_env_sample_room_id (room_id),
	KEY ix_env_sensor_sample (sensor_id, sampled_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS furniture_instance (
	id INTEGER NOT NULL AUTO_INCREMENT,
	room_id INTEGER NOT NULL,
	type_code VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	name VARCHAR(120) NOT NULL,
	x_cm DOUBLE NOT NULL,
	y_cm DOUBLE NOT NULL,
	w_cm DOUBLE NOT NULL,
	h_cm DOUBLE NOT NULL,
	rot_deg DOUBLE NOT NULL,
	blocks_robot BOOL NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(room_id) REFERENCES room (id),
	FOREIGN KEY(type_code) REFERENCES device_type (type_code),
	KEY ix_furniture_instance_room_id (room_id),
	KEY ix_furniture_instance_type_code (type_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS scene_rule (
	id INTEGER NOT NULL AUTO_INCREMENT,
	name VARCHAR(120) NOT NULL,
	scope VARCHAR(12) NOT NULL,
	room_id INTEGER,
	priority INTEGER NOT NULL,
	revision INTEGER NOT NULL,
	trigger_type VARCHAR(16) NOT NULL,
	source VARCHAR(12) NOT NULL,
	condition_config JSON NOT NULL,
	actions_config JSON NOT NULL,
	enabled BOOL NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(room_id) REFERENCES room (id),
	KEY ix_scene_rule_room_id (room_id),
	KEY ix_scene_rule_trigger_type (trigger_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS scene_preset (
    rule_id INTEGER NOT NULL PRIMARY KEY,
    FOREIGN KEY(rule_id) REFERENCES scene_rule (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS device_instance (
	device_id VARCHAR(96) COLLATE utf8mb4_0900_bin NOT NULL,
	type_code VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	name VARCHAR(120) NOT NULL,
	furniture_id INTEGER,
	room_id INTEGER,
	online_status VARCHAR(8) NOT NULL,
	current_state JSON NOT NULL,
	manual_override_until DATETIME(3),
	updated_at DATETIME(3) NOT NULL,
	fault VARCHAR(16),
	PRIMARY KEY (device_id),
	CONSTRAINT device_binding CHECK ((furniture_id IS NULL) <> (room_id IS NULL)),
	FOREIGN KEY(type_code) REFERENCES device_type (type_code),
	UNIQUE (furniture_id),
	FOREIGN KEY(furniture_id) REFERENCES furniture_instance (id),
	FOREIGN KEY(room_id) REFERENCES room (id),
	KEY ix_device_instance_room_id (room_id),
	KEY ix_device_instance_type_code (type_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS scene_run (
	run_id VARCHAR(64) NOT NULL,
	scene_id INTEGER,
	revision INTEGER NOT NULL,
	status VARCHAR(20) NOT NULL,
	started_at DATETIME(3) NOT NULL,
	inputs JSON NOT NULL,
	progress JSON NOT NULL,
	PRIMARY KEY (run_id),
	FOREIGN KEY(scene_id) REFERENCES scene_rule (id) ON DELETE SET NULL,
	KEY ix_scene_run_scene_id (scene_id),
	KEY ix_scene_run_started_at (started_at),
	KEY ix_scene_run_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS command_log (
	order_id INTEGER NOT NULL AUTO_INCREMENT,
	request_id VARCHAR(128) COLLATE utf8mb4_0900_bin NOT NULL,
	device_id VARCHAR(96) COLLATE utf8mb4_0900_bin NOT NULL,
	actor VARCHAR(96) NOT NULL,
	fingerprint VARCHAR(64) NOT NULL,
	capability VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	value JSON NOT NULL,
	source VARCHAR(12) NOT NULL,
	status VARCHAR(12) NOT NULL,
	accepted_at DATETIME(3) NOT NULL,
	finished_at DATETIME(3),
	error JSON,
	PRIMARY KEY (order_id),
	UNIQUE (request_id),
	FOREIGN KEY(device_id) REFERENCES device_instance (device_id) ON DELETE CASCADE,
	KEY ix_command_log_device_id (device_id),
	KEY ix_command_pending (status, order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS robot_task (
	task_id VARCHAR(64) NOT NULL,
	robot_id VARCHAR(96) COLLATE utf8mb4_0900_bin NOT NULL,
	floor_plan_id INTEGER NOT NULL,
	plan_revision INTEGER NOT NULL,
	target_room_id INTEGER,
	created_at DATETIME(3) NOT NULL,
	started_at DATETIME(3),
	status VARCHAR(16) NOT NULL,
	plan JSON NOT NULL,
	track JSON,
	PRIMARY KEY (task_id),
	FOREIGN KEY(robot_id) REFERENCES device_instance (device_id) ON DELETE CASCADE,
	FOREIGN KEY(floor_plan_id) REFERENCES floor_plan (id),
	KEY ix_robot_task_floor_plan_id (floor_plan_id),
	KEY ix_robot_task_robot_id (robot_id),
	KEY ix_robot_task_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS state_log (
	id INTEGER NOT NULL AUTO_INCREMENT,
	device_id VARCHAR(96) COLLATE utf8mb4_0900_bin NOT NULL,
	capability VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
	value JSON NOT NULL,
	sampled_at DATETIME(3) NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(device_id) REFERENCES device_instance (device_id) ON DELETE CASCADE,
	KEY ix_state_log_device_sample (device_id, sampled_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS house_mode (
    floor_plan_id INTEGER NOT NULL PRIMARY KEY,
    scene_id INTEGER NOT NULL,
    name VARCHAR(120) NOT NULL,
    started_at DATETIME(3) NOT NULL,
    FOREIGN KEY(floor_plan_id) REFERENCES floor_plan (id) ON DELETE CASCADE,
    FOREIGN KEY(scene_id) REFERENCES scene_rule (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS home_schedule (
    id INTEGER NOT NULL AUTO_INCREMENT PRIMARY KEY,
    floor_plan_id INTEGER NOT NULL,
    scene_id INTEGER,
    robot_id VARCHAR(96) COLLATE utf8mb4_0900_bin,
    weekdays JSON NOT NULL,
    clock VARCHAR(5) NOT NULL,
    enabled BOOL NOT NULL,
    last_day VARCHAR(10),
    result VARCHAR(256),
    FOREIGN KEY(floor_plan_id) REFERENCES floor_plan (id) ON DELETE CASCADE,
    FOREIGN KEY(scene_id) REFERENCES scene_rule (id) ON DELETE CASCADE,
    FOREIGN KEY(robot_id) REFERENCES device_instance (device_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS power_rating (
    device_id VARCHAR(96) COLLATE utf8mb4_0900_bin NOT NULL PRIMARY KEY,
    watts DOUBLE NOT NULL,
    FOREIGN KEY(device_id) REFERENCES device_instance (device_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE IF NOT EXISTS previous_layout (
    floor_plan_id INTEGER NOT NULL PRIMARY KEY,
    archive JSON NOT NULL,
    FOREIGN KEY(floor_plan_id) REFERENCES floor_plan (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

INSERT IGNORE INTO stream_head (id, seq, replay_floor) VALUES (1, 0, 0);
