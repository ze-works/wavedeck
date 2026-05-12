// ILA / VIO demo for the Ti375C529 Titanium Development Kit.
//
// Self-contained: no external pins are required besides the JTAG TAP and
// the on-chip OSC_0 block.  The peripheral XML wires:
//   - OSC_0 → `clk` (internal oscillator)
//   - dev-kit user switch (active-low) → `rstn`  (GPIOL_52)
//   - hard JTAG TAP USER1 channel → jtag_inst1_*
//
// Debug profile:
//   VIO (host -> FPGA): vio_run, vio_rst
//   VIO (FPGA -> host): counter_q, tick_q
//   LA  (capture):      counter_q (32b), tick_q (1b)

module counter_top (
    input         clk,
    input         rstn,

    // JTAG bscan from hard JTAG block (USER1 channel)
    input         jtag_inst1_CAPTURE,
    input         jtag_inst1_DRCK,
    input         jtag_inst1_RESET,
    input         jtag_inst1_RUNTEST,
    input         jtag_inst1_SEL,
    input         jtag_inst1_SHIFT,
    input         jtag_inst1_TCK,
    input         jtag_inst1_TDI,
    input         jtag_inst1_TMS,
    input         jtag_inst1_UPDATE,
    output        jtag_inst1_TDO
);

    wire        vio_run;
    wire        vio_rst;
    reg  [31:0] counter_q;
    reg         tick_q;

    wire counter_rstn = rstn & ~vio_rst;

    always @(posedge clk) begin
        if (!counter_rstn) begin
            counter_q <= 32'd0;
            tick_q    <= 1'b0;
        end else if (vio_run) begin
            counter_q <= counter_q + 32'd1;
            // tick stays high for 1024 cycles per 16M-cycle wrap so capture-cond
            // filters can latch a useful number of samples — a single-cycle pulse
            // gets eaten by the FIFO's din_p2 register and never appears in the
            // captured buffer.
            tick_q    <= (counter_q[23:10] == 14'd0);
        end
    end

    edb_top edb_top_inst (
        .bscan_CAPTURE   ( jtag_inst1_CAPTURE ),
        .bscan_DRCK      ( jtag_inst1_DRCK    ),
        .bscan_RESET     ( jtag_inst1_RESET   ),
        .bscan_RUNTEST   ( jtag_inst1_RUNTEST ),
        .bscan_SEL       ( jtag_inst1_SEL     ),
        .bscan_SHIFT     ( jtag_inst1_SHIFT   ),
        .bscan_TCK       ( jtag_inst1_TCK     ),
        .bscan_TDI       ( jtag_inst1_TDI     ),
        .bscan_TMS       ( jtag_inst1_TMS     ),
        .bscan_UPDATE    ( jtag_inst1_UPDATE  ),
        .bscan_TDO       ( jtag_inst1_TDO     ),

        .vio0_clk        ( clk        ),
        .vio0_counter    ( counter_q  ),
        .vio0_tick       ( tick_q     ),
        .vio0_vio_run    ( vio_run    ),
        .vio0_vio_rst    ( vio_rst    ),

        .la0_clk         ( clk        ),
        .la0_counter     ( counter_q  ),
        .la0_tick        ( tick_q     )
    );

endmodule
