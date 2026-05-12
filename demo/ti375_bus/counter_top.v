// Bus-decoder demo for the Ti375C529 Titanium Development Kit.
//
// Self-contained synthetic traffic generators for AXI4-Lite, AXI4-Full
// and AXI4-Stream, all clocked on the same `clk` and all running while
// `vio_run` is high.  Every bus line is exposed to la0 so the WebUI
// decoders can be exercised end-to-end against deterministic patterns.
//
// AXI4-Lite (data_width=32, addr_width=8):
//   The master loops over a 4-entry pattern table, issuing
//     WR 0x00=0xA0A0_A0A0
//     WR 0x04=0xB1B1_B1B1
//     RD 0x00 (-> 0xA0A0_A0A0)
//     RD 0x04 (-> 0xB1B1_B1B1)
//   indefinitely.  The slave is a tiny 4x32 register file.
//
// AXI4-Full (data_width=32, addr_width=12, len up to 4 beats):
//   The master issues a burst write of 4 beats with INCR ARSIZE=2 and
//   then a burst read of 4 beats from the same address.  Data values
//   are 0xC0DE0000, 0xC0DE0001, 0xC0DE0002, 0xC0DE0003.  The slave is a
//   tiny 16x32 memory.
//
// AXI4-Stream (data_width=16, with TLAST every 8 beats):
//   The producer increments TDATA every cycle that TVALID && TREADY,
//   and asserts TLAST on every 8th accepted beat.  The consumer drops
//   TREADY for 1 cycle every 4 beats so back-pressure is visible.
//
// LA probe naming follows AXI conventions (awvalid/awready/awaddr/...)
// so the auto-detector in the WebUI can match them by regex.

module counter_top (
    input         clk,
    input         rstn,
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
    wire vio_run, vio_rst;
    // Power-on reset: the dev-board rstn pin starts deasserted (high)
    // so without this we'd never see the !rstn branch run and the
    // bus-slave default values (awready=1 etc.) would never be set.
    reg [4:0] por_cnt = 5'd31;
    reg       por_rstn = 1'b0;
    always @(posedge clk) begin
        if (por_cnt != 0) begin por_cnt <= por_cnt - 5'd1; por_rstn <= 1'b0; end
        else                      por_rstn <= 1'b1;
    end
    wire rstn_int = rstn & ~vio_rst & por_rstn;

    // =====================================================================
    // AXI4-Lite traffic
    // =====================================================================
    wire        axil_awvalid, axil_awready;
    wire [7:0]  axil_awaddr;
    wire        axil_wvalid,  axil_wready;
    wire [31:0] axil_wdata;
    wire [3:0]  axil_wstrb;
    wire        axil_bvalid,  axil_bready;
    wire [1:0]  axil_bresp;
    wire        axil_arvalid, axil_arready;
    wire [7:0]  axil_araddr;
    wire        axil_rvalid,  axil_rready;
    wire [31:0] axil_rdata;
    wire [1:0]  axil_rresp;

    axil_master u_axil_m (
        .clk(clk), .rstn(rstn_int), .run(vio_run),
        .awvalid(axil_awvalid), .awready(axil_awready), .awaddr(axil_awaddr),
        .wvalid (axil_wvalid),  .wready (axil_wready),  .wdata (axil_wdata), .wstrb(axil_wstrb),
        .bvalid (axil_bvalid),  .bready (axil_bready),  .bresp (axil_bresp),
        .arvalid(axil_arvalid), .arready(axil_arready), .araddr(axil_araddr),
        .rvalid (axil_rvalid),  .rready (axil_rready),  .rdata (axil_rdata), .rresp(axil_rresp)
    );
    axil_slave u_axil_s (
        .clk(clk), .rstn(rstn_int),
        .awvalid(axil_awvalid), .awready(axil_awready), .awaddr(axil_awaddr),
        .wvalid (axil_wvalid),  .wready (axil_wready),  .wdata (axil_wdata),
        .bvalid (axil_bvalid),  .bready (axil_bready),  .bresp (axil_bresp),
        .arvalid(axil_arvalid), .arready(axil_arready), .araddr(axil_araddr),
        .rvalid (axil_rvalid),  .rready (axil_rready),  .rdata (axil_rdata), .rresp(axil_rresp)
    );

    // =====================================================================
    // AXI4-Full burst traffic
    // =====================================================================
    wire        axi_awvalid, axi_awready;
    wire [11:0] axi_awaddr;
    wire [3:0]  axi_awlen;
    wire [2:0]  axi_awsize;
    wire [1:0]  axi_awburst;
    wire        axi_wvalid,  axi_wready, axi_wlast;
    wire [31:0] axi_wdata;
    wire [3:0]  axi_wstrb;
    wire        axi_bvalid,  axi_bready;
    wire [1:0]  axi_bresp;
    wire        axi_arvalid, axi_arready;
    wire [11:0] axi_araddr;
    wire [3:0]  axi_arlen;
    wire [2:0]  axi_arsize;
    wire [1:0]  axi_arburst;
    wire        axi_rvalid,  axi_rready, axi_rlast;
    wire [31:0] axi_rdata;
    wire [1:0]  axi_rresp;

    axi_master u_axi_m (
        .clk(clk), .rstn(rstn_int), .run(vio_run),
        .awvalid(axi_awvalid), .awready(axi_awready), .awaddr(axi_awaddr),
        .awlen(axi_awlen), .awsize(axi_awsize), .awburst(axi_awburst),
        .wvalid(axi_wvalid), .wready(axi_wready), .wdata(axi_wdata), .wstrb(axi_wstrb), .wlast(axi_wlast),
        .bvalid(axi_bvalid), .bready(axi_bready), .bresp(axi_bresp),
        .arvalid(axi_arvalid), .arready(axi_arready), .araddr(axi_araddr),
        .arlen(axi_arlen), .arsize(axi_arsize), .arburst(axi_arburst),
        .rvalid(axi_rvalid), .rready(axi_rready), .rdata(axi_rdata), .rresp(axi_rresp), .rlast(axi_rlast)
    );
    axi_slave u_axi_s (
        .clk(clk), .rstn(rstn_int),
        .awvalid(axi_awvalid), .awready(axi_awready), .awaddr(axi_awaddr), .awlen(axi_awlen),
        .wvalid(axi_wvalid), .wready(axi_wready), .wdata(axi_wdata), .wlast(axi_wlast),
        .bvalid(axi_bvalid), .bready(axi_bready), .bresp(axi_bresp),
        .arvalid(axi_arvalid), .arready(axi_arready), .araddr(axi_araddr), .arlen(axi_arlen),
        .rvalid(axi_rvalid), .rready(axi_rready), .rdata(axi_rdata), .rresp(axi_rresp), .rlast(axi_rlast)
    );

    // =====================================================================
    // AXI4-Stream traffic
    // =====================================================================
    wire        as_tvalid, as_tready, as_tlast;
    wire [15:0] as_tdata;
    axis_producer u_axis_p (
        .clk(clk), .rstn(rstn_int), .run(vio_run),
        .tvalid(as_tvalid), .tready(as_tready),
        .tdata (as_tdata),  .tlast (as_tlast)
    );
    axis_consumer u_axis_c (
        .clk(clk), .rstn(rstn_int),
        .tvalid(as_tvalid), .tready(as_tready), .tlast(as_tlast)
    );

    edb_top edb_top_inst (
        .bscan_CAPTURE(jtag_inst1_CAPTURE),
        .bscan_DRCK   (jtag_inst1_DRCK),
        .bscan_RESET  (jtag_inst1_RESET),
        .bscan_RUNTEST(jtag_inst1_RUNTEST),
        .bscan_SEL    (jtag_inst1_SEL),
        .bscan_SHIFT  (jtag_inst1_SHIFT),
        .bscan_TCK    (jtag_inst1_TCK),
        .bscan_TDI    (jtag_inst1_TDI),
        .bscan_TMS    (jtag_inst1_TMS),
        .bscan_UPDATE (jtag_inst1_UPDATE),
        .bscan_TDO    (jtag_inst1_TDO),

        .vio0_clk     (clk),
        .vio0_vio_run (vio_run),
        .vio0_vio_rst (vio_rst),

        .la0_clk         (clk),
        // AXI-Lite
        .la0_axil_awvalid(axil_awvalid), .la0_axil_awready(axil_awready), .la0_axil_awaddr(axil_awaddr),
        .la0_axil_wvalid (axil_wvalid),  .la0_axil_wready (axil_wready),  .la0_axil_wdata (axil_wdata), .la0_axil_wstrb(axil_wstrb),
        .la0_axil_bvalid (axil_bvalid),  .la0_axil_bready (axil_bready),  .la0_axil_bresp (axil_bresp),
        .la0_axil_arvalid(axil_arvalid), .la0_axil_arready(axil_arready), .la0_axil_araddr(axil_araddr),
        .la0_axil_rvalid (axil_rvalid),  .la0_axil_rready (axil_rready),  .la0_axil_rdata (axil_rdata), .la0_axil_rresp(axil_rresp),
        // AXI-Full
        .la0_axi_awvalid(axi_awvalid), .la0_axi_awready(axi_awready), .la0_axi_awaddr(axi_awaddr),
        .la0_axi_awlen (axi_awlen),    .la0_axi_awsize (axi_awsize),  .la0_axi_awburst(axi_awburst),
        .la0_axi_wvalid(axi_wvalid),   .la0_axi_wready (axi_wready),  .la0_axi_wdata(axi_wdata),
        .la0_axi_wstrb (axi_wstrb),    .la0_axi_wlast  (axi_wlast),
        .la0_axi_bvalid(axi_bvalid),   .la0_axi_bready (axi_bready),  .la0_axi_bresp(axi_bresp),
        .la0_axi_arvalid(axi_arvalid), .la0_axi_arready(axi_arready), .la0_axi_araddr(axi_araddr),
        .la0_axi_arlen (axi_arlen),    .la0_axi_arsize (axi_arsize),  .la0_axi_arburst(axi_arburst),
        .la0_axi_rvalid(axi_rvalid),   .la0_axi_rready (axi_rready),  .la0_axi_rdata(axi_rdata),
        .la0_axi_rresp (axi_rresp),    .la0_axi_rlast  (axi_rlast),
        // AXI-Stream
        .la0_as_tvalid (as_tvalid),    .la0_as_tready  (as_tready),
        .la0_as_tdata  (as_tdata),     .la0_as_tlast   (as_tlast)
    );
endmodule

// =========================================================================
// AXI4-Lite master — 4-step loop: WR0, WR1, RD0, RD1
// =========================================================================
module axil_master (
    input  clk, rstn, run,
    output reg        awvalid, output reg [7:0] awaddr,
    input             awready,
    output reg        wvalid,  output reg [31:0] wdata, output reg [3:0] wstrb,
    input             wready,
    input             bvalid,  output reg        bready, input [1:0] bresp,
    output reg        arvalid, output reg [7:0] araddr,
    input             arready,
    input             rvalid,  output reg        rready, input [31:0] rdata, input [1:0] rresp
);
    localparam S_IDLE = 4'd0, S_AW = 4'd1, S_W = 4'd2, S_B = 4'd3,
               S_AR   = 4'd4, S_R = 4'd5, S_GAP = 4'd6;
    reg [3:0] st;
    reg [1:0] step;                    // 0:WR0 1:WR1 2:RD0 3:RD1
    reg [7:0] gap;

    wire [7:0]  cur_addr = (step[0]==1'b0) ? 8'h00 : 8'h04;
    wire [31:0] cur_data = (step[0]==1'b0) ? 32'hA0A0_A0A0 : 32'hB1B1_B1B1;
    wire        cur_is_read = step[1];

    always @(posedge clk) begin
        if (!rstn) begin
            st <= S_IDLE; step <= 2'd0; gap <= 8'd0;
            awvalid <= 0; wvalid <= 0; bready <= 0; arvalid <= 0; rready <= 0;
            awaddr  <= 0; wdata  <= 0; wstrb  <= 0; araddr  <= 0;
        end else if (!run) begin
            st <= S_IDLE;
        end else case (st)
            S_IDLE: begin
                if (!cur_is_read) begin awvalid <= 1; awaddr <= cur_addr; st <= S_AW; end
                else              begin arvalid <= 1; araddr <= cur_addr; st <= S_AR; end
            end
            S_AW: if (awready) begin
                awvalid <= 0;
                wvalid  <= 1; wdata <= cur_data; wstrb <= 4'hF; st <= S_W;
            end
            S_W: if (wready) begin
                wvalid <= 0; bready <= 1; st <= S_B;
            end
            S_B: if (bvalid) begin
                bready <= 0; step <= step + 2'd1; gap <= 8'd16; st <= S_GAP;
            end
            S_AR: if (arready) begin
                arvalid <= 0; rready <= 1; st <= S_R;
            end
            S_R: if (rvalid) begin
                rready <= 0; step <= step + 2'd1; gap <= 8'd16; st <= S_GAP;
            end
            S_GAP: begin
                if (gap == 0) st <= S_IDLE;
                else gap <= gap - 8'd1;
            end
            default: st <= S_IDLE;
        endcase
    end
endmodule

// =========================================================================
// AXI4-Lite slave — 4x32 reg file
// =========================================================================
module axil_slave (
    input  clk, rstn,
    input             awvalid, output reg awready, input [7:0] awaddr,
    input             wvalid,  output reg wready,  input [31:0] wdata,
    output reg        bvalid,  input bready,       output [1:0] bresp,
    input             arvalid, output reg arready, input [7:0] araddr,
    output reg        rvalid,  input rready,       output reg [31:0] rdata, output [1:0] rresp
);
    assign bresp = 2'b00;
    assign rresp = 2'b00;
    reg [31:0] mem [0:3];
    reg [7:0]  wr_addr_q;
    always @(posedge clk) begin
        if (!rstn) begin
            awready <= 1; wready <= 0; bvalid <= 0;
            arready <= 1; rvalid <= 0; rdata <= 0;
            mem[0] <= 0; mem[1] <= 0; mem[2] <= 0; mem[3] <= 0;
            wr_addr_q <= 0;
        end else begin
            // Write address — accept while not waiting for data
            if (awvalid && awready) begin
                wr_addr_q <= awaddr; awready <= 0; wready <= 1;
            end
            if (wvalid && wready) begin
                mem[wr_addr_q[3:2]] <= wdata;
                wready <= 0; bvalid <= 1;
            end
            if (bvalid && bready) begin
                bvalid <= 0; awready <= 1;
            end
            // Read
            if (arvalid && arready) begin
                rdata <= mem[araddr[3:2]];
                arready <= 0; rvalid <= 1;
            end
            if (rvalid && rready) begin
                rvalid <= 0; arready <= 1;
            end
        end
    end
endmodule

// =========================================================================
// AXI4-Full master — alternating 4-beat WR / 4-beat RD bursts
// =========================================================================
module axi_master (
    input  clk, rstn, run,
    output reg         awvalid, input awready, output reg [11:0] awaddr,
    output reg [3:0]   awlen,   output reg [2:0] awsize, output reg [1:0] awburst,
    output reg         wvalid,  input wready, output reg [31:0] wdata,
    output reg [3:0]   wstrb,   output reg wlast,
    input              bvalid,  output reg bready, input [1:0] bresp,
    output reg         arvalid, input arready, output reg [11:0] araddr,
    output reg [3:0]   arlen,   output reg [2:0] arsize, output reg [1:0] arburst,
    input              rvalid,  output reg rready, input [31:0] rdata,
    input [1:0]        rresp,   input rlast
);
    localparam S_IDLE = 4'd0, S_AW = 4'd1, S_W = 4'd2, S_B = 4'd3,
               S_AR   = 4'd4, S_R = 4'd5, S_GAP = 4'd6;
    reg [3:0] st;
    reg       is_read;
    reg [3:0] beat;
    reg [7:0] gap;

    always @(posedge clk) begin
        if (!rstn) begin
            st <= S_IDLE; is_read <= 0; beat <= 0; gap <= 0;
            awvalid <= 0; wvalid <= 0; bready <= 0; arvalid <= 0; rready <= 0;
            awaddr <= 12'h100; awlen <= 4'd3; awsize <= 3'd2; awburst <= 2'b01;
            araddr <= 12'h100; arlen <= 4'd3; arsize <= 3'd2; arburst <= 2'b01;
            wdata <= 0; wstrb <= 4'hF; wlast <= 0;
        end else if (!run) begin
            st <= S_IDLE;
        end else case (st)
            S_IDLE: begin
                if (!is_read) begin
                    awvalid <= 1; awaddr <= 12'h100; awlen <= 4'd3; awsize <= 3'd2; awburst <= 2'b01;
                    st <= S_AW;
                end else begin
                    arvalid <= 1; araddr <= 12'h100; arlen <= 4'd3; arsize <= 3'd2; arburst <= 2'b01;
                    st <= S_AR;
                end
                beat <= 0;
            end
            S_AW: if (awready) begin
                awvalid <= 0;
                wvalid <= 1; wdata <= 32'hC0DE_0000; wstrb <= 4'hF;
                wlast  <= 1'b0;
                st <= S_W;
            end
            S_W: if (wready) begin
                if (beat == awlen) begin
                    wvalid <= 0; wlast <= 0; bready <= 1; st <= S_B;
                end else begin
                    beat <= beat + 4'd1;
                    wdata <= 32'hC0DE_0000 + {28'd0, beat} + 32'd1;
                    wlast <= (beat == awlen - 4'd1);
                end
            end
            S_B: if (bvalid) begin
                bready <= 0; is_read <= 1; gap <= 8'd16; st <= S_GAP;
            end
            S_AR: if (arready) begin
                arvalid <= 0; rready <= 1; st <= S_R;
            end
            S_R: if (rvalid) begin
                if (rlast) begin
                    rready <= 0; is_read <= 0; gap <= 8'd16; st <= S_GAP;
                end else begin
                    beat <= beat + 4'd1;
                end
            end
            S_GAP: begin
                if (gap == 0) st <= S_IDLE;
                else gap <= gap - 8'd1;
            end
            default: st <= S_IDLE;
        endcase
    end
endmodule

// =========================================================================
// AXI4-Full slave — 16x32 memory
// =========================================================================
module axi_slave (
    input  clk, rstn,
    input             awvalid, output reg awready, input [11:0] awaddr, input [3:0] awlen,
    input             wvalid,  output reg wready,  input [31:0] wdata, input wlast,
    output reg        bvalid,  input  bready,      output [1:0] bresp,
    input             arvalid, output reg arready, input [11:0] araddr, input [3:0] arlen,
    output reg        rvalid,  input  rready,      output reg [31:0] rdata,
    output [1:0]      rresp,   output reg rlast
);
    assign bresp = 2'b00;
    assign rresp = 2'b00;
    reg [31:0] mem [0:15];
    reg [3:0]  wr_idx;
    reg [3:0]  rd_idx;
    reg [3:0]  rd_left;
    always @(posedge clk) begin
        if (!rstn) begin
            awready <= 1; wready <= 0; bvalid <= 0;
            arready <= 1; rvalid <= 0; rdata <= 0; rlast <= 0;
            wr_idx <= 0; rd_idx <= 0; rd_left <= 0;
        end else begin
            // Write
            if (awvalid && awready) begin
                wr_idx <= awaddr[5:2]; awready <= 0; wready <= 1;
            end
            if (wvalid && wready) begin
                mem[wr_idx] <= wdata;
                wr_idx      <= wr_idx + 4'd1;
                if (wlast) begin wready <= 0; bvalid <= 1; end
            end
            if (bvalid && bready) begin
                bvalid <= 0; awready <= 1;
            end
            // Read — accept AR, start streaming R beats
            if (arvalid && arready) begin
                rd_idx  <= araddr[5:2] + 4'd1;  // next beat index
                rd_left <= arlen;
                arready <= 0; rvalid <= 1;
                rdata   <= mem[araddr[5:2]];
                rlast   <= (arlen == 4'd0);
            end
            if (rvalid && rready) begin
                if (rlast) begin
                    rvalid <= 0; rlast <= 0; arready <= 1;
                end else begin
                    rdata   <= mem[rd_idx];
                    rd_idx  <= rd_idx + 4'd1;
                    rd_left <= rd_left - 4'd1;
                    rlast   <= (rd_left == 4'd1);
                end
            end
        end
    end
endmodule

// =========================================================================
// AXI4-Stream producer — TDATA = running counter, TLAST every 8 beats
// =========================================================================
module axis_producer (
    input  clk, rstn, run,
    output reg        tvalid, input tready,
    output reg [15:0] tdata,  output reg tlast
);
    reg [2:0] beat_in_frame;
    always @(posedge clk) begin
        if (!rstn) begin
            tvalid <= 0; tdata <= 0; tlast <= 0; beat_in_frame <= 0;
        end else if (!run) begin
            tvalid <= 0;
        end else begin
            if (!tvalid) begin
                tvalid <= 1;
                tlast  <= (beat_in_frame == 3'd7);
            end else if (tready) begin
                tdata <= tdata + 16'd1;
                beat_in_frame <= beat_in_frame + 3'd1;
                tlast <= (beat_in_frame == 3'd6);   // next will be the 8th -> last
            end
        end
    end
endmodule

// =========================================================================
// AXI4-Stream consumer — drops TREADY for 1 cycle every 4 accepted beats
// =========================================================================
module axis_consumer (
    input  clk, rstn,
    input        tvalid, output reg tready, input tlast
);
    reg [1:0] cnt;
    always @(posedge clk) begin
        if (!rstn) begin tready <= 1; cnt <= 0; end
        else if (tvalid && tready) begin
            cnt <= cnt + 2'd1;
            tready <= (cnt != 2'd3);     // pause for one cycle every 4 beats
        end else tready <= 1;
    end
endmodule
